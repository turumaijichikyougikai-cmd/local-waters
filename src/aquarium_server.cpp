// Fleet aquarium: authoritative 3D fish simulation (60 Hz) + HTTP/SSE server (30 Hz).
//
// One process simulates a single 4400 x 1920 underwater world shared by three Macs. Four habitats:
// "genryu" (a beech-forest headwater stream, the default), "kushiro" (a marshland river),
// "iso" (a Japanese rocky shore) and "reef" (a tropical coral reef). An unseen angler now and then
// drifts a dry fly over the stream, strips a streamer through the river, or lowers a live squid for
// the giant grouper (kue) of the rocky shore. Both rivers flow away from picard and its waterfall.
// Threads: a simulation thread (fixed 1/60 s step) and one poll()-driven network thread.
// Every socket is non-blocking, so a slow viewer only loses its own frames.
//
// Build: clang++ -std=c++20 -O3 -Wall -Wextra -pthread src/aquarium_server.cpp -o aquarium_server
// Env:   AQUARIUM_PORT (18880), AQUARIUM_WEB_DIR (./web), AQUARIUM_SEED (random)

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <charconv>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <map>
#include <memory>
#include <mutex>
#include <numbers>
#include <optional>
#include <random>
#include <span>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

namespace {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

constexpr double kPi = std::numbers::pi;
constexpr double kTau = 2.0 * kPi;
constexpr double kStep = 1.0 / 60.0;
constexpr double kWorldW = 4400.0;
constexpr double kWorldH = 1920.0;
constexpr double kDepthUnits = 1500.0;  // world units per 1.0 of normalized depth z

double clampd(double v, double lo, double hi) { return std::min(hi, std::max(lo, v)); }
double lerp(double a, double b, double t) { return a + (b - a) * t; }
double smooth(double a, double b, double x) {
  const double t = clampd((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
double wrapPi(double a) {
  a = std::fmod(a + kPi, kTau);
  if (a < 0) a += kTau;
  return a - kPi;
}
// Frame-rate independent exponential approach factor.
double ease(double dt, double tau) { return 1.0 - std::exp(-dt / tau); }

struct Vec3 {
  double x = 0, y = 0, z = 0;
  Vec3 operator+(const Vec3& o) const { return {x + o.x, y + o.y, z + o.z}; }
  Vec3 operator-(const Vec3& o) const { return {x - o.x, y - o.y, z - o.z}; }
  Vec3 operator*(double k) const { return {x * k, y * k, z * k}; }
  Vec3& operator+=(const Vec3& o) { x += o.x; y += o.y; z += o.z; return *this; }
  double len() const { return std::sqrt(x * x + y * y + z * z); }
  Vec3 unit() const { const double l = len(); return l > 1e-9 ? *this * (1.0 / l) : Vec3{}; }
};

// ---------------------------------------------------------------------------------------------
// Underwater current: curl of a multi-octave 3D gradient noise, hence divergence-free.
// ---------------------------------------------------------------------------------------------
class CurrentField {
 public:
  explicit CurrentField(std::mt19937& rng) {
    for (int i = 0; i < 256; ++i) perm_[static_cast<size_t>(i)] = static_cast<uint8_t>(i);
    std::shuffle(perm_.begin(), perm_.begin() + 256, rng);
    for (size_t i = 0; i < 256; ++i) perm_[i + 256] = perm_[i];
  }

  // Water velocity in world units / second.
  Vec3 at(double x, double y, double t) const {
    constexpr double e = 4.0;
    const double dPsiDy = (psi(x, y + e, t) - psi(x, y - e, t)) / (2 * e);
    const double dPsiDx = (psi(x + e, y, t) - psi(x - e, y, t)) / (2 * e);
    return {dPsiDy, -dPsiDx * 0.7, 0.0};
  }

 private:
  double psi(double x, double y, double t) const {
    return 4200.0 * noise(x / 900.0, y / 900.0, t * 0.045) +
           1150.0 * noise(x / 380.0 + 31.7, y / 380.0, t * 0.11) +
           300.0 * noise(x / 150.0, y / 150.0 + 57.3, t * 0.23);
  }
  static double fade(double t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  static double grad(uint8_t h, double x, double y, double z) {
    const int k = h & 15;
    const double u = k < 8 ? x : y;
    const double v = k < 4 ? y : (k == 12 || k == 14 ? x : z);
    return ((k & 1) ? -u : u) + ((k & 2) ? -v : v);
  }
  double noise(double x, double y, double z) const {
    const double fx = std::floor(x), fy = std::floor(y), fz = std::floor(z);
    const size_t X = static_cast<size_t>(static_cast<int64_t>(fx) & 255);
    const size_t Y = static_cast<size_t>(static_cast<int64_t>(fy) & 255);
    const size_t Z = static_cast<size_t>(static_cast<int64_t>(fz) & 255);
    x -= fx; y -= fy; z -= fz;
    const double u = fade(x), v = fade(y), w = fade(z);
    const size_t A = (perm_[X] + Y) & 255, B = (perm_[(X + 1) & 255] + Y) & 255;
    const size_t AA = (perm_[A] + Z) & 255, AB = (perm_[A + 1] + Z) & 255;
    const size_t BA = (perm_[B] + Z) & 255, BB = (perm_[B + 1] + Z) & 255;
    const double lo = lerp(lerp(grad(perm_[AA], x, y, z), grad(perm_[BA], x - 1, y, z), u),
                           lerp(grad(perm_[AB], x, y - 1, z), grad(perm_[BB], x - 1, y - 1, z), u), v);
    const double hi = lerp(lerp(grad(perm_[AA + 1], x, y, z - 1), grad(perm_[BA + 1], x - 1, y, z - 1), u),
                           lerp(grad(perm_[AB + 1], x, y - 1, z - 1), grad(perm_[BB + 1], x - 1, y - 1, z - 1), u), v);
    return lerp(lo, hi, w);
  }
  std::array<uint8_t, 512> perm_{};
};

// ---------------------------------------------------------------------------------------------
// World layout
// ---------------------------------------------------------------------------------------------
struct ScreenDef {
  const char* name;
  double w, h, y;
  const char* label;
  bool portrait;
};
constexpr std::array<ScreenDef, 3> kScreens{{
    {"spock", 1600, 1034, 500, "spock (MBP16)", false},
    {"scotty", 1600, 1034, 500, "scotty (MBP16)", false},
    {"picard", 1200, 1920, 0, "picard (縦)", true},
}};
using Order = std::array<int, 3>;  // left-to-right indices into kScreens
constexpr std::array<Order, 6> kPresets{{{0, 1, 2}, {2, 1, 0}, {1, 0, 2}, {0, 2, 1}, {2, 0, 1}, {1, 2, 0}}};

// Reef masses traced from the tank backdrops, in screen-local world units. They occupy depth
// from the back glass up to kReefFront; nearer fish pass in front of them.
struct Reef { int screen; double cx, cy, rx, ry; };
constexpr double kReefFront = 0.80;
constexpr std::array<Reef, 7> kCoralReefs{{
    {0, 60, 1130, 400, 370}, {0, 598, 1276, 240, 134},
    {1, 508, 1306, 240, 164}, {1, 836, 1157, 284, 105}, {1, 1120, 1306, 224, 164},
    {2, 1108, 1053, 415, 859}, {2, 526, 1440, 166, 152},
}};
constexpr std::array<Reef, 9> kIsoRocks{{
    {0, 90, 1130, 420, 450}, {0, 520, 1180, 220, 250}, {0, 770, 1430, 290, 180},
    {1, 690, 1140, 180, 185}, {1, 870, 1340, 235, 150}, {1, 1100, 1190, 165, 125}, {1, 380, 1150, 100, 80},
    {2, 1090, 880, 400, 800}, {2, 150, 1620, 250, 180},
}};

// Boulders of the mountain stream; logs, water weed and the undercut bank of the marshland river.
constexpr std::array<Reef, 8> kGenryuRocks{{
    {0, 90, 1010, 160, 180}, {0, 680, 1200, 230, 140}, {0, 300, 1400, 330, 150},
    {1, 470, 1240, 280, 160}, {1, 1160, 1210, 310, 170},
    {2, 1000, 1150, 330, 700}, {2, 600, 1600, 190, 120}, {2, 200, 1480, 150, 90},
}};
constexpr std::array<Reef, 6> kKushiroSnags{{
    {0, 350, 1050, 420, 170}, {0, 700, 1250, 280, 150}, {1, 800, 1170, 520, 170},
    {2, 950, 1230, 330, 330}, {2, 960, 780, 320, 240}, {2, 300, 1640, 220, 90},
}};

// Lies: spots where the current is slack enough to hold. Deep ones belong to the biggest fish.
struct Lie { int screen; double x, y; bool deep; };
constexpr std::array<Lie, 30> kGenryuLies{{
    {0, 1050, 1160, true}, {0, 960, 1280, true}, {0, 480, 950, false}, {0, 700, 980, false},
    {0, 1000, 900, false}, {0, 1180, 1060, false}, {0, 1350, 1190, false}, {0, 1250, 1320, false},
    {1, 840, 1150, true}, {1, 150, 1180, true}, {1, 900, 1000, true}, {1, 120, 1040, false},
    {1, 330, 1000, false}, {1, 640, 1010, false}, {1, 1000, 930, false}, {1, 1350, 970, false},
    {1, 1480, 1120, false}, {1, 800, 1270, false}, {1, 1250, 1340, false},
    {2, 560, 980, true}, {2, 470, 1180, true}, {2, 600, 780, true}, {2, 340, 1330, true},
    {2, 220, 1080, false}, {2, 360, 860, false}, {2, 520, 640, false}, {2, 300, 1240, false},
    {2, 620, 1380, false}, {2, 180, 1400, false}, {2, 440, 1500, false},
}};
constexpr std::array<Lie, 30> kKushiroLies{{
    {0, 1150, 1130, true}, {0, 1000, 1330, true}, {0, 1250, 950, true}, {0, 1080, 1060, false},
    {0, 1300, 1240, false}, {0, 900, 960, false}, {0, 650, 880, false}, {0, 1450, 1000, false},
    {0, 1200, 1370, false},
    {1, 800, 900, true}, {1, 1330, 1240, true}, {1, 260, 1180, true}, {1, 150, 1080, false},
    {1, 300, 980, false}, {1, 620, 940, false}, {1, 900, 960, false}, {1, 1180, 980, false},
    {1, 1480, 1180, false}, {1, 1400, 1020, false}, {1, 560, 1330, false},
    {2, 560, 1330, true}, {2, 420, 1180, true}, {2, 590, 1480, true}, {2, 430, 1000, true},
    {2, 250, 1120, false}, {2, 380, 860, false}, {2, 300, 1350, false}, {2, 480, 640, false},
    {2, 200, 1500, false}, {2, 620, 1560, false},
}};

// Caves and crevices where a grouper lies in wait, and the ledges rockfish cling to.
struct Lair { int screen; double x, y; };
constexpr std::array<Lair, 8> kLairs{{
    {0, 690, 1290}, {0, 1010, 1330},
    {1, 545, 1240}, {1, 905, 1180}, {1, 1290, 1300},
    {2, 800, 1430}, {2, 720, 1610}, {2, 520, 1640},
}};

// ---------------------------------------------------------------------------------------------
// Species
// ---------------------------------------------------------------------------------------------
enum SwimMode { kCarangiform = 0, kRajiform = 1, kChelonian = 2, kReefGlider = 3, kCephalopod = 4 };
// Lair: waits in caves. Bottom: hovers over the rocks at the foot of the reef.
// Stream: holds in a lie with its nose to the current, then moves on to another one.
enum class Habit { Cruiser, Reef, Lair, Bottom, Stream };

struct Species {
  const char* key;
  const char* name;
  int count;
  double szLo, szHi;
  int mode;
  Habit habit;
  double vLo, vHi;          // cruise speed, units/s
  double sprint;            // burst multiplier when feeding
  double turnMax, turnTau;  // rad/s, s
  double pitchMax;          // rad
  double fracLo, fracHi;    // preferred share of the visible water column (0 surface, 1 sand)
  double zLo, zHi;
  double height;            // body height / length
  double stride;            // body lengths travelled per tail beat
  double burst;             // 0 = steady stroke, 1 = strong burst-and-coast
  double percept;           // neighbour radius in body lengths (0 = does not school)
  double wSep, wAli, wCoh;
  double appetite;
  std::array<int, 6> groups;  // group sizes, 0-terminated
  double quarry = 0;          // how often this species is the one that takes the fly
  double idleBeat = 0;        // slowest tail beat while holding against the current, Hz
  double dart = 0;            // dashes per second at drifting food while holding
  int trophies = 0;           // the first this many groups are old giants
  double bigLo = 0, bigHi = 0;
};

constexpr std::array<Species, 7> kReefSpecies{{
    {"manta", "マンタ", 2, 280, 320, kRajiform, Habit::Cruiser, 62, 78, 1.35, 0.62, 0.70, 0.34,
     0.08, 0.56, 0.45, 0.65, 0.50, 0.92, 0.0, 0.0, 1.0, 0.0, 0.0, 0.30, {1, 1, 0, 0}},
    {"sea_turtle", "アオウミガメ", 2, 175, 205, kChelonian, Habit::Cruiser, 48, 64, 1.5, 0.72, 0.55, 0.50,
     0.08, 0.66, 0.58, 0.82, 0.47, 0.85, 0.15, 0.0, 1.0, 0.0, 0.0, 0.75, {1, 1, 0, 0}},
    {"blue_tang", "ナンヨウハギ", 6, 88, 108, kCarangiform, Habit::Reef, 54, 82, 2.1, 2.1, 0.17, 0.55,
     0.25, 0.86, 0.68, 0.98, 0.48, 0.60, 0.65, 3.6, 1.15, 0.42, 0.55, 1.0, {6, 0, 0, 0}},
    {"clownfish", "カクレクマノミ", 7, 62, 78, kCarangiform, Habit::Reef, 34, 58, 2.5, 3.0, 0.12, 0.70,
     0.58, 0.98, 0.78, 1.05, 0.55, 0.38, 0.45, 3.0, 1.2, 0.14, 0.40, 1.0, {3, 2, 2, 0}},
    {"moorish_idol", "ツノダシ", 5, 105, 128, kReefGlider, Habit::Reef, 50, 74, 1.9, 1.6, 0.24, 0.45,
     0.28, 0.86, 0.66, 0.96, 0.72, 0.62, 0.75, 3.2, 1.2, 0.40, 0.55, 0.9, {3, 2, 0, 0}},
    {"emperor_angel", "タテジマキンチャクダイ", 4, 118, 142, kCarangiform, Habit::Reef, 42, 64, 1.9, 1.4, 0.26,
     0.45, 0.40, 0.95, 0.72, 1.00, 0.62, 0.55, 0.55, 0.0, 1.3, 0.0, 0.0, 0.9, {1, 1, 1, 1}},
    {"silver_jack", "ギンガメアジ", 18, 92, 114, kCarangiform, Habit::Cruiser, 118, 142, 1.8, 1.75, 0.20, 0.38,
     0.08, 0.62, 0.48, 0.80, 0.42, 0.74, 0.50, 3.8, 1.25, 1.05, 0.80, 0.8, {18, 0, 0, 0}},
}};

constexpr std::array<Species, 7> kIsoSpecies{{
    {"kue", "クエ", 2, 280, 330, kCarangiform, Habit::Lair, 46, 58, 1.5, 0.75, 0.50, 0.40,
     0.60, 0.97, 0.62, 0.88, 0.42, 0.72, 0.55, 0.0, 0.8, 0.0, 0.0, 0.0, {1, 1, 0, 0}},
    {"ishidai", "イシダイ", 5, 96, 118, kCarangiform, Habit::Reef, 64, 92, 2.0, 2.0, 0.17, 0.50,
     0.28, 0.88, 0.68, 0.98, 0.60, 0.60, 0.60, 3.4, 1.15, 0.36, 0.50, 1.0, {3, 2, 0, 0}},
    {"ishigakidai", "イシガキダイ", 5, 92, 112, kCarangiform, Habit::Reef, 58, 84, 2.0, 1.9, 0.18, 0.50,
     0.34, 0.92, 0.68, 0.98, 0.60, 0.60, 0.60, 3.2, 1.2, 0.30, 0.45, 1.0, {3, 2, 0, 0}},
    {"gure", "グレ（メジナ）", 16, 78, 98, kCarangiform, Habit::Cruiser, 80, 108, 2.4, 2.4, 0.15, 0.55,
     0.05, 0.50, 0.56, 0.94, 0.48, 0.52, 0.55, 3.8, 1.2, 0.78, 0.78, 1.2, {16, 0, 0, 0}},
    {"hiramasa", "ヒラマサ", 8, 148, 178, kCarangiform, Habit::Cruiser, 178, 212, 1.55, 1.35, 0.22, 0.34,
     0.10, 0.60, 0.46, 0.76, 0.30, 0.62, 0.35, 3.6, 1.25, 1.10, 0.80, 0.5, {8, 0, 0, 0}},
    {"kasago", "カサゴ", 5, 70, 86, kCarangiform, Habit::Bottom, 13, 20, 2.6, 1.5, 0.26, 0.40,
     0.86, 1.00, 0.78, 1.04, 0.42, 0.40, 0.70, 0.0, 1.2, 0.0, 0.0, 0.5, {1, 1, 1, 2}},
    {"aoriika", "アオリイカ", 4, 94, 116, kCephalopod, Habit::Reef, 44, 64, 1.9, 1.3, 0.30, 0.34,
     0.20, 0.70, 0.60, 0.95, 0.26, 0.62, 0.0, 4.0, 1.3, 0.55, 0.55, 0.35, {2, 2, 0, 0}},
}};
constexpr int kKue = 0;  // index into kIsoSpecies

constexpr std::array<Species, 4> kGenryuSpecies{{
    {"iwana", "イワナ", 10, 105, 145, kCarangiform, Habit::Stream, 62, 84, 2.6, 2.2, 0.16, 0.50,
     0.40, 0.95, 0.66, 0.98, 0.24, 0.62, 0.45, 2.6, 1.3, 0.12, 0.08, 1.1, {1, 1, 2, 2, 2, 2},
     0.5, 1.15, 0.025, 2, 185, 215},
    {"yamame", "ヤマメ", 14, 88, 116, kCarangiform, Habit::Stream, 72, 98, 2.9, 2.7, 0.12, 0.55,
     0.14, 0.68, 0.62, 0.98, 0.26, 0.62, 0.55, 3.0, 1.25, 0.20, 0.14, 1.3, {4, 4, 3, 3, 0, 0},
     0.5, 1.50, 0.11},
    {"rainbow_trout", "ニジマス", 5, 125, 156, kCarangiform, Habit::Cruiser, 108, 136, 2.1, 1.9, 0.18, 0.42,
     0.16, 0.70, 0.58, 0.92, 0.27, 0.66, 0.50, 3.4, 1.25, 0.60, 0.40, 1.0, {3, 2, 0, 0, 0, 0},
     0.0, 1.40, 0.05},
    {"kajika", "カジカ", 6, 66, 84, kCarangiform, Habit::Bottom, 13, 20, 2.6, 1.6, 0.24, 0.30,
     0.88, 1.00, 0.78, 0.90, 0.30, 0.40, 0.70, 0.0, 1.2, 0.0, 0.0, 0.45, {1, 1, 1, 1, 1, 1}},
}};

constexpr std::array<Species, 5> kKushiroSpecies{{
    {"itou", "イトウ", 2, 295, 345, kCarangiform, Habit::Stream, 58, 76, 2.2, 0.85, 0.42, 0.36,
     0.42, 0.90, 0.66, 0.92, 0.21, 0.70, 0.50, 0.0, 0.9, 0.0, 0.0, 0.25, {1, 1, 0, 0, 0, 0},
     0.75, 0.42, 0.0, 2, 295, 345},
    {"amemasu", "アメマス", 8, 122, 156, kCarangiform, Habit::Stream, 66, 90, 2.4, 2.0, 0.17, 0.48,
     0.30, 0.86, 0.64, 0.98, 0.24, 0.62, 0.50, 3.0, 1.25, 0.22, 0.14, 1.0, {3, 3, 2, 0, 0, 0},
     0.125, 1.10, 0.04},
    {"rainbow_trout", "ニジマス", 8, 120, 158, kCarangiform, Habit::Cruiser, 100, 130, 2.1, 1.9, 0.18, 0.42,
     0.14, 0.72, 0.58, 0.94, 0.27, 0.66, 0.50, 3.4, 1.25, 0.60, 0.40, 1.0, {3, 3, 2, 0, 0, 0},
     0.125, 1.30, 0.05},
    {"yamame", "ヤマメ", 10, 86, 112, kCarangiform, Habit::Stream, 72, 98, 2.9, 2.7, 0.12, 0.55,
     0.12, 0.66, 0.62, 0.98, 0.26, 0.62, 0.55, 3.0, 1.25, 0.20, 0.14, 1.3, {4, 3, 3, 0, 0, 0},
     0.0, 1.50, 0.10},
    {"kajika", "カジカ", 6, 64, 80, kCarangiform, Habit::Bottom, 13, 20, 2.6, 1.6, 0.24, 0.30,
     0.88, 1.00, 0.78, 0.90, 0.30, 0.40, 0.70, 0.0, 1.2, 0.0, 0.0, 0.45, {1, 1, 1, 1, 1, 1}},
}};

// What the angler of a habitat fishes with.
enum class Lure { None, Aoriika, DryFly, StreamerFly };
constexpr std::array<std::string_view, 4> kLureNames{"", "aoriika", "dry_fly", "streamer_fly"};

struct Habitat {
  std::string_view key;
  std::span<const Species> species;
  std::span<const Reef> reefs;
  std::string_view sound;                 // signature soundscape
  Lure lure;
  std::array<double, 3> top;              // highest y fish roam to, per screen of kScreens
  std::array<double, 3> surface{};        // water surface in the backdrop photo (rivers only)
  double flow = 0;                        // river current, units/s
  std::span<const Lie> lies{};
  double restLo = 0, restHi = 0;          // seconds between two casts
  double first = 0;                       // seconds until the first cast, so nobody waits for the show
};
constexpr std::array<Habitat, 4> kHabitats{{
    {"genryu", kGenryuSpecies, kGenryuRocks, "keiryu", Lure::DryFly, {690, 605, 250}, {650, 580, 212}, 52, kGenryuLies, 30, 50, 10},
    {"kushiro", kKushiroSpecies, kKushiroSnags, "keiryu", Lure::StreamerFly, {640, 600, 250}, {600, 570, 215}, 40, kKushiroLies, 34, 54, 10},
    {"iso", kIsoSpecies, kIsoRocks, "coral", Lure::Aoriika, {560, 560, 95}, {}, 0, {}, 38, 62, 12},
    {"reef", kReefSpecies, kCoralReefs, "churaumi", Lure::None, {560, 560, 95}},
}};

struct Fish {
  int id = 0, sp = 0, group = 0;
  double size = 100;
  Vec3 pos;                  // x, y world units; z = normalized depth (0.45 far .. 1.05 near)
  Vec3 vel;                  // world velocity including current drift
  double yaw = 0, yawRate = 0;  // 0 = facing right, +-pi = left, +pi/2 = toward the viewer
  double pitch = 0;          // nose-up positive
  double speed = 60, cruise = 60;
  double phase = 0, bend = 0, effort = 1;
  bool bursting = true;
  int turnLatch = 0;         // +1/-1 while committed to one side of a U-turn
  double wanderYaw = 0, wanderPitch = 0;
  double zHome = 0.7, fracHome = 0.5;
  Vec3 offset;               // personal station inside the group
  double satiety = 0;
  double chew = 0;           // seconds until the mouth is free again
  double goalDist = 1e3;     // to the group's roaming goal
  double urge = 0;           // > 0: swim at this speed instead of cruising
  double agility = 1;        // turn-rate multiplier
  double away = 0;           // seconds left out of the water after being landed
  bool transit = false;      // travelling back in from the open sea
  double hold = 0;           // 0 travelling .. 1 on station in the current
  double ahead = 0;          // distance to its station, measured upstream
  double dart = 0;           // seconds left of a dash at something edible
  Vec3 dartTo;               // how far from its station the dash leads
};

struct Group {
  int sp = 0;
  Vec3 goal;
  double timer = 0;
  int turnBias = 1;
  Vec3 centroid;
  int n = 0;
  int home = -1;             // preferred monitor (Lair, Bottom, the first giant of a river)
  bool deep = false;         // giants claim the deep lies
  bool resting = false;      // river cruisers: on station between two journeys
};

struct Pellet {
  int id;
  double x, y, z, vx, vy, flutter, age, rest;
  bool floats = false;       // a mayfly riding the surface film
};

// Line, lure and whatever hangs on it.
struct Rig {
  enum class St { Idle, Dropping, Dangling, Strike, Fighting, Landed, BrokeOff, Cooldown };
  St st = St::Idle;
  Lure lure = Lure::None;
  double age = 0, dur = 0;   // seconds in this state, planned length
  int screen = 2;
  double tx = 0, ty = 0;     // where the line enters the water
  double x = 0, y = 0, z = 0.86;  // hook
  double depth = 1200;       // target depth of the lure
  double tension = 0;
  double line = 0;           // paid-out length while a fish is on
  double phase = 0;          // squid stroke, pulse of the streamer's feathers
  int taker = -1;            // index into fish_ of the fish that will take, or has taken, the lure
  bool bait = false;         // lure free in the water rather than in the fish's mouth
  bool landing = false;      // outcome of the fight, decided at the strike
  bool breached = false;
  Vec3 run;                  // where the hooked fish is trying to go
  double runTimer = 0, splashTimer = 0;
  int runSide = 1;
  double sx = 0, sy = 0;     // where the line went slack at the end of the fight
  double from = 0;           // dry fly: depth the fish rises from.  Streamer: direction of the retrieve
  double strip = 0, pause = 0;  // seconds left of the current strip, or of the pause after it

  bool active() const { return st != St::Idle && st != St::Cooldown; }
  bool hooked() const { return st == St::Strike || st == St::Fighting || st == St::Landed; }
  bool fly() const { return lure == Lure::DryFly || lure == Lure::StreamerFly; }
  bool on() const { return hooked() && !bait; }
};
constexpr std::array<std::string_view, 8> kRigNames{
    "IDLE", "DROPPING", "DANGLING", "STRIKE", "FIGHTING", "LANDED", "BROKE_OFF", "COOLDOWN"};

// Moments the viewers should see or hear, handed to the network thread.
struct Moment {
  enum class Kind { Ripple, Splash, Strike, Struggle, FlyCast, FlyTake } kind;
  double x, y, t;
  bool big = false;
};

// ---------------------------------------------------------------------------------------------
// JSON output helpers
// ---------------------------------------------------------------------------------------------
void putInt(std::string& out, long long v) {
  char buf[24];
  const auto r = std::to_chars(buf, buf + sizeof buf, v);
  out.append(buf, r.ptr);
}
// Compact fixed-point number without trailing zeros.
void putNum(std::string& out, double v, int decimals) {
  if (!std::isfinite(v)) v = 0;
  static constexpr std::array<double, 5> kPow{1, 10, 100, 1000, 10000};
  const double scale = kPow[static_cast<size_t>(decimals)];
  long long n = std::llround(v * scale);
  if (n < 0) { out += '-'; n = -n; }
  const long long s = static_cast<long long>(scale);
  putInt(out, n / s);
  long long frac = n % s;
  if (frac == 0) return;
  char buf[8];
  int len = decimals;
  for (int i = decimals - 1; i >= 0; --i) { buf[i] = static_cast<char>('0' + frac % 10); frac /= 10; }
  while (len > 0 && buf[len - 1] == '0') --len;
  out += '.';
  out.append(buf, static_cast<size_t>(len));
}

constexpr std::array<std::string_view, 4> kLightings{"day", "sunset", "deepnight", "biolum"};
constexpr std::array<std::string_view, 6> kSounds{"keiryu", "coral", "churaumi", "whale", "suikinkutsu", "ambient"};

// ---------------------------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------------------------
class World {
 public:
  explicit World(uint32_t seed) : rng_(seed), current_(rng_) {
    layout();
    restock();
  }

  double time() const { return t_; }
  size_t fishCount() const { return fish_.size(); }
  const Order& order() const { return order_; }
  std::string_view lighting() const { return lighting_; }
  std::string_view habitat() const { return habitat_->key; }
  std::string_view sound() const { return sound_; }
  std::string_view rigState() const { return kRigNames[static_cast<size_t>(rig_.st)]; }

  bool setLighting(std::string_view v) { return choose(kLightings, v, lighting_); }
  bool setSound(std::string_view v) { return choose(kSounds, v, sound_); }
  bool setHabitat(std::string_view v) {
    for (const auto& h : kHabitats) {
      if (h.key != v) continue;
      if (habitat_ == &h) return true;
      habitat_ = &h;
      sound_ = h.sound;
      restock();
      return true;
    }
    return false;
  }

  // Casts now, whatever this habitat is fished with. False without an angler or while a line is in the water.
  bool cast() {
    if (!hasAngler() || rig_.active()) return false;
    startRig();
    return true;
  }
  bool hasAngler() const { return habitat_->lure != Lure::None; }

  std::vector<Moment> takeMoments() { return std::exchange(moments_, {}); }

  // Everything keeps its place on its own monitor; only the monitors trade places.
  void setOrder(const Order& next) {
    const auto oldX = screenX_;
    const auto oldOrder = order_;
    order_ = next;
    layout();
    auto remap = [&](double x) {
      const int s = screenAt(x, oldOrder, oldX);
      return x - oldX[static_cast<size_t>(s)] + screenX_[static_cast<size_t>(s)];
    };
    for (auto& f : fish_) f.pos.x = remap(f.pos.x);
    for (auto& p : pellets_) p.x = remap(p.x);
    const auto rs = static_cast<size_t>(rig_.screen);
    for (double* x : {&rig_.tx, &rig_.x, &rig_.run.x, &rig_.sx}) *x += screenX_[rs] - oldX[rs];
    for (auto& g : groups_) g.timer = 0;
  }
  void cycleOrder() {
    const auto it = std::find(kPresets.begin(), kPresets.end(), order_);
    const size_t i = it == kPresets.end() ? 0 : static_cast<size_t>(it - kPresets.begin());
    setOrder(kPresets[(i + 1) % kPresets.size()]);
  }

  void feed(double wx, double wy) {
    wx = clampd(wx, 10, kWorldW - 10);
    wy = clampd(wy, 5, kWorldH - 60);
    const int n = iso() ? 26 + static_cast<int>(uni(0, 9)) : 14 + static_cast<int>(uni(0, 7));  // krill comes in a cloud
    if (river()) wy = std::max(wy, habitat_->surface[static_cast<size_t>(screenAt(wx))]);
    for (int i = 0; i < n; ++i) {
      if (pellets_.size() >= 180) pellets_.pop_front();
      const double a = uni(0, kTau), r = (iso() ? 74 : 46) * std::sqrt(uni(0, 1));
      pellets_.push_back({nextPellet_++, clampd(wx + r * std::cos(a), 5, kWorldW - 5), wy + r * std::sin(a) * 0.5,
                          uni(0.72, 0.94), uni(-26, 26), uni(-8, 26), uni(0, kTau), 0, 0, river() && i % 5 < 2});
    }
  }

  void step() {
    t_ += kStep;
    stepPellets();
    stepGroups();
    stepRig();
    stepFish();
  }

  std::string metaJson() const {
    std::string o;
    o.reserve(4096);
    o += "{\"engine\":\"C++20\",\"sim_hz\":60,\"stream_hz\":30,\"t\":";
    putNum(o, t_, 3);
    o += ",\"order\":";
    putOrder(o, order_);
    o += ",\"lighting\":\"";
    o += lighting_;
    o += "\",\"habitat\":\"";
    o += habitat_->key;
    o += "\",\"sound\":\"";
    o += sound_;
    o += "\",\"lure\":\"";
    o += kLureNames[static_cast<size_t>(habitat_->lure)];
    o += "\",\"flow\":";
    putNum(o, flow_, 1);
    o += ",\"world\":{\"w\":4400,\"h\":1920},\"screens\":{";
    for (size_t i = 0; i < 3; ++i) {
      const auto& s = kScreens[static_cast<size_t>(order_[i])];
      if (i) o += ',';
      o += '"'; o += s.name; o += "\":{\"name\":\""; o += s.name; o += "\",\"x\":";
      putNum(o, screenX_[static_cast<size_t>(order_[i])], 0);
      o += ",\"y\":"; putNum(o, s.y, 0);
      o += ",\"w\":"; putNum(o, s.w, 0);
      o += ",\"h\":"; putNum(o, s.h, 0);
      o += ",\"orient\":\""; o += s.portrait ? "portrait" : "landscape";
      o += "\",\"label\":\""; o += s.label; o += "\"}";
    }
    o += "},\"presets\":[";
    for (size_t i = 0; i < kPresets.size(); ++i) {
      if (i) o += ',';
      putOrder(o, kPresets[i]);
    }
    o += "],\"species_count\":";
    putInt(o, static_cast<long long>(habitat_->species.size()));
    o += ",\"species_names\":{";
    for (size_t i = 0; i < habitat_->species.size(); ++i) {
      const auto& sp = habitat_->species[i];
      if (i) o += ',';
      o += '"'; o += sp.key; o += "\":\""; o += sp.name; o += '"';
    }
    o += '}';
    o += ",\"creature_count\":";
    putInt(o, static_cast<long long>(fish_.size()));
    o += ",\"creatures_meta\":[";
    for (size_t i = 0; i < fish_.size(); ++i) {
      const auto& f = fish_[i];
      const auto& sp = spec(f);
      if (i) o += ',';
      o += "{\"id\":"; putInt(o, f.id);
      o += ",\"sp\":\""; o += sp.key;
      o += "\",\"name\":\""; o += sp.name;
      o += "\",\"sz\":"; putNum(o, f.size, 1);
      o += ",\"swim_mode\":"; putInt(o, sp.mode);
      o += '}';
    }
    o += "]}";
    return o;
  }

  std::string frameJson() const {
    std::string o;
    o.reserve(4096);
    o += "{\"t\":";
    putNum(o, t_, 4);
    o += ",\"c\":[";
    for (size_t i = 0; i < fish_.size(); ++i) {
      const auto& f = fish_[i];
      if (i) o += ',';
      o += '['; putInt(o, f.id);
      o += ','; putNum(o, f.pos.x, 2);
      o += ','; putNum(o, f.pos.y, 2);
      o += ','; putNum(o, f.pos.z, 4);
      o += ','; putNum(o, f.vel.x, 1);
      o += ','; putNum(o, f.vel.y, 1);
      o += ','; putNum(o, f.phase, 3);
      o += ','; putNum(o, f.bend, 3);
      o += ','; putNum(o, f.yaw, 4);
      o += ']';
    }
    o += "],\"f\":[";
    bool first = true;
    for (const auto& p : pellets_) {
      if (!first) o += ',';
      first = false;
      o += '['; putInt(o, p.id);
      o += ','; putNum(o, p.x, 1);
      o += ','; putNum(o, p.y, 1);
      if (p.floats) o += ",1";
      o += ']';
    }
    o += "],\"rig\":";
    putRig(o);
    o += '}';
    return o;
  }

  static void putOrder(std::string& o, const Order& ord) {
    o += '[';
    for (size_t i = 0; i < 3; ++i) {
      if (i) o += ',';
      o += '"'; o += kScreens[static_cast<size_t>(ord[i])].name; o += '"';
    }
    o += ']';
  }

 private:
  const Species& spec(const Fish& f) const { return habitat_->species[static_cast<size_t>(f.sp)]; }
  bool iso() const { return habitat_->lure == Lure::Aoriika; }
  bool river() const { return habitat_->flow > 0; }
  template <size_t N>
  static bool choose(const std::array<std::string_view, N>& options, std::string_view v, std::string_view& out) {
    const auto it = std::find(options.begin(), options.end(), v);
    if (it == options.end()) return false;
    out = *it;
    return true;
  }
  void moment(Moment::Kind kind, double x, double y, bool big = false) { moments_.push_back({kind, x, y, t_, big}); }

  // Replaces every creature, then lets them find natural formations without advancing the shared clock.
  void restock() {
    fish_.clear();
    groups_.clear();
    pellets_.clear();
    rig_ = Rig{};
    rigTimer_ = 1e9;
    layout();
    populate();
    const double now = t_;
    for (int i = 0; i < 60 * 25; ++i) step();
    t_ = now;
    moments_.clear();
    rigTimer_ = habitat_->first;
  }

  void putRig(std::string& o) const {
    if (!rig_.active()) { o += "null"; return; }
    const auto& r = rig_;
    o += "{\"st\":\""; o += rigState();
    o += "\",\"lure\":\""; o += kLureNames[static_cast<size_t>(r.lure)];
    o += "\",\"tx\":"; putNum(o, r.tx, 1);
    o += ",\"ty\":"; putNum(o, r.ty, 1);
    o += ",\"x\":"; putNum(o, r.x, 1);
    o += ",\"y\":"; putNum(o, r.y, 1);
    o += ",\"z\":"; putNum(o, r.z, 3);
    o += ",\"ten\":"; putNum(o, r.tension, 3);
    o += ",\"kid\":"; putInt(o, r.taker < 0 ? 0 : fish_[static_cast<size_t>(r.taker)].id);
    o += ",\"sp\":"; putNum(o, r.phase, 3);
    o += ",\"age\":"; putNum(o, r.age, 3);
    o += ",\"bait\":"; o += r.bait ? '1' : '0';
    o += ",\"on\":"; o += r.on() ? '1' : '0';
    o += '}';
  }
  double uni(double a, double b) { return std::uniform_real_distribution<double>(a, b)(rng_); }
  double gauss() { return normal_(rng_); }

  void layout() {
    double x = 0;
    for (int s : order_) {
      screenX_[static_cast<size_t>(s)] = x;
      x += kScreens[static_cast<size_t>(s)].w;
    }
    flow_ = order_[0] == 2 ? habitat_->flow : -habitat_->flow;  // away from the waterfall on picard
  }
  static int screenAt(double x, const Order& ord, const std::array<double, 3>& xs) {
    int hit = ord[0];
    for (int s : ord) if (x >= xs[static_cast<size_t>(s)]) hit = s;
    return hit;
  }
  int screenAt(double x) const { return screenAt(x, order_, screenX_); }

  // Visible water column at x. Next to a landscape monitor the portrait column narrows smoothly,
  // so a fish leaving picard is already inside the band the neighbour can show.
  std::pair<double, double> band(double x) const {
    constexpr double bottom = 1430, tallBottom = 1800, ramp = 420;
    // The two landscape monitors may differ; the change is spread around the point between them.
    const auto& tops = habitat_->top;
    const double mid = 0.5 * (screenX_[0] + screenX_[1] + kScreens[0].w), dir = screenX_[1] > screenX_[0] ? 1 : -1;
    const double top = lerp(tops[0], tops[1], smooth(-300, 300, (x - mid) * dir)), tallTop = tops[2];
    double k = 0;
    for (size_t i = 0; i < 3; ++i) {
      const auto s = static_cast<size_t>(order_[i]);
      if (!kScreens[s].portrait) continue;
      const double x0 = screenX_[s], x1 = x0 + kScreens[s].w;
      const double left = i == 0 ? 1.0 : smooth(x0 - 40, x0 + ramp, x);
      const double right = i == 2 ? 1.0 : 1.0 - smooth(x1 - ramp, x1 + 40, x);
      k = std::max(k, std::min(left, right));
    }
    return {lerp(top, tallTop, k), lerp(bottom, tallBottom, k)};
  }

  void populate() {
    int slot = static_cast<int>(uni(0, 3));
    for (int si = 0; si < static_cast<int>(habitat_->species.size()); ++si) {
      const auto& sp = habitat_->species[static_cast<size_t>(si)];
      int nth = 0;
      for (int size : sp.groups) {
        if (size == 0) break;
        const int gi = static_cast<int>(groups_.size());
        Group g;
        g.sp = si;
        g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
        auto s = static_cast<size_t>(order_[static_cast<size_t>(slot++ % 3)]);
        // One grouper owns picard's cave; the other one holds the boulders of the landscape monitors.
        if (sp.habit == Habit::Lair) s = nth == 0 ? 2 : 1;
        // Rivers likewise: the first giant keeps picard's pool, the other one roams.
        g.deep = nth < sp.trophies;
        if (g.deep) s = nth == 0 ? 2 : 1;
        g.home = static_cast<int>(s);
        if (g.deep && nth > 0) g.home = -1;
        ++nth;
        const double cx = screenX_[s] + uni(0.25, 0.75) * kScreens[s].w;
        const auto [lo, hi] = band(cx);
        const double cy = lerp(lo, hi, uni(sp.fracLo, sp.fracHi));
        const double yaw = uni(0, 1) < 0.5 ? 0.0 : kPi;
        const double zc = uni(lerp(sp.zLo, sp.zHi, 0.3), lerp(sp.zLo, sp.zHi, 0.7));
        for (int i = 0; i < size; ++i) {
          Fish f;
          f.id = nextFish_++;
          f.sp = si;
          f.group = gi;
          f.size = g.deep ? uni(sp.bigLo, sp.bigHi) : uni(sp.szLo, sp.szHi);
          const double spread = size > 1 ? sp.szHi * std::cbrt(size) * 0.75 : 0;
          f.offset = {gauss() * spread * 0.8, gauss() * spread * 0.45, gauss() * 0.07};
          // Trout holding side by side keep their distance, each in a slot of its own.
          if ((sp.habit == Habit::Stream || river()) && sp.habit != Habit::Bottom && size > 1) f.offset = {(i - 0.5 * (size - 1)) * sp.szHi * 1.5 + gauss() * 22, (i % 2 ? 46 : -46) + gauss() * 20, gauss() * 0.07};
          f.zHome = size > 6 ? clampd(zc + gauss() * 0.09, sp.zLo, sp.zHi) : uni(sp.zLo, sp.zHi);
          f.fracHome = uni(sp.fracLo, sp.fracHi);
          f.pos = {cx + f.offset.x, clampd(cy + f.offset.y, lo, hi), f.zHome};
          f.yaw = yaw;
          f.cruise = f.speed = uni(sp.vLo, sp.vHi);
          f.phase = uni(0, kTau);
          fish_.push_back(f);
        }
        groups_.push_back(g);
      }
    }
  }

  // --- goals -----------------------------------------------------------------------------------
  void stepGroups() {
    for (auto& g : groups_) { g.centroid = {}; g.n = 0; }
    for (const auto& f : fish_) {
      auto& g = groups_[static_cast<size_t>(f.group)];
      g.centroid += f.pos;
      ++g.n;
    }
    for (auto& g : groups_) {
      if (g.n) g.centroid = g.centroid * (1.0 / g.n);
      g.timer -= kStep;
      const auto& sp = habitat_->species[static_cast<size_t>(g.sp)];
      const double reach = sp.habit == Habit::Cruiser ? 230.0 : 190.0;
      const double dist = std::hypot(g.goal.x - g.centroid.x, g.goal.y - g.centroid.y);
      if (g.timer <= 0 || (dist < reach && sp.habit == Habit::Cruiser && !g.resting)) pickGoal(g, sp);
      else if (dist < reach && g.timer > 4 && sp.habit == Habit::Reef) g.timer = uni(0.8, 4);  // linger, then move on
    }
  }

  // Emptier monitors attract the next visitor, so no display is left without life for long.
  int quietScreen() {
    std::array<double, 3> load{};
    for (const auto& f : fish_) {
      const auto s = static_cast<size_t>(screenAt(f.pos.x));
      load[s] += std::sqrt(f.size) / kScreens[s].w;
    }
    int best = 0;
    double bestScore = 1e9;
    for (int s = 0; s < 3; ++s) {
      const double score = load[static_cast<size_t>(s)] * uni(0.55, 1.45);
      if (score < bestScore) { bestScore = score; best = s; }
    }
    return best;
  }

  void pickGoal(Group& g, const Species& sp) {
    if (sp.habit == Habit::Lair) return pickLair(g, sp);
    if (sp.habit == Habit::Bottom) return pickLedge(g, sp);
    if (sp.habit == Habit::Stream) return pickLie(g, sp);
    // Even a cruiser cannot fight the river all day: most journeys end nose to the current in a lie.
    g.resting = river() && !g.resting && uni(0, 1) < 0.80;
    if (g.resting) return pickLie(g, sp);
    const int here = screenAt(g.centroid.x);
    int s = here;
    if (sp.habit == Habit::Cruiser) {
      s = uni(0, 1) < 0.55 ? quietScreen() : order_[static_cast<size_t>(uni(0, 2.999))];
      if (s == here) s = order_[static_cast<size_t>(uni(0, 2.999))];
    } else if (uni(0, 1) < (sp.mode == kCarangiform && sp.stride < 0.5 ? 0.14 : 0.34)) {
      s = quietScreen();
    }
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double x0 = screenX_[static_cast<size_t>(s)];

    if (sp.habit == Habit::Reef && uni(0, 1) < 0.72) {
      // Patrol along the contour of one of this monitor's reef masses.
      std::array<const Reef*, 9> local{};
      size_t n = 0;
      for (const auto& r : habitat_->reefs) if (r.screen == s) local[n++] = &r;
      const Reef& r = *local[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
      const double a = uni(0.08, 0.92) * kPi;
      g.goal.x = x0 + clampd(r.cx + r.rx * 0.95 * std::cos(a), 90, def.w - 90);
      const double y = r.cy - r.ry * std::sin(a) * uni(0.35, 1.12);
      const auto [lo, hi] = band(g.goal.x);
      g.goal.y = clampd(y, lerp(lo, hi, sp.fracLo), lerp(lo, hi, sp.fracHi));
    } else {
      g.goal.x = x0 + uni(0.12, 0.88) * def.w;
      const auto [lo, hi] = band(g.goal.x);
      double frac = uni(sp.fracLo, sp.fracHi);
      if (def.portrait && uni(0, 1) < 0.5) frac = uni(0, 1) < 0.5 ? uni(0.02, 0.16) : uni(0.76, 0.97);
      if (iso()) frac = std::min(frac, uni(0.5, 1.0) * sp.fracHi);  // the deep water here belongs to the grouper
      g.goal.y = lerp(lo, hi, frac);
    }
    g.goal.z = uni(sp.zLo, sp.zHi);
    g.timer = sp.habit == Habit::Cruiser ? uni(35, 60) : uni(14, 32);
    g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
  }

  void pickLair(Group& g, const Species& sp) {
    int s = g.home;
    if (s != 2) s = uni(0, 1) < 0.58 ? 1 : 0;
    std::array<const Lair*, 8> local{};
    size_t n = 0;
    for (const auto& l : kLairs) if (l.screen == s) local[n++] = &l;
    const Lair& l = *local[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
    const double x0 = screenX_[static_cast<size_t>(s)];
    g.goal = {x0 + l.x + uni(-60, 60), l.y + uni(-45, 45), uni(sp.zLo, lerp(sp.zLo, sp.zHi, 0.5))};
    if (uni(0, 1) < 0.28) {  // a stately round in front of the rocks
      const auto& def = kScreens[static_cast<size_t>(s)];
      g.goal.x = x0 + uni(0.2, 0.8) * def.w;
      const auto [lo, hi] = band(g.goal.x);
      g.goal.y = lerp(lo, hi, uni(sp.fracLo, 0.88));
      g.goal.z = uni(0.74, sp.zHi);
    }
    g.timer = uni(24, 44);
    g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
  }

  // The next place to hold; most moves lead to another monitor sooner or later.
  void pickLie(Group& g, const Species& sp) {
    const bool settled = g.home >= 0 && g.deep;  // the giant of the pool seldom leaves it
    int s = settled ? g.home : screenAt(g.centroid.x);
    if (uni(0, 1) < (settled ? 0.16 : 0.48)) s = uni(0, 1) < 0.55 ? quietScreen() : order_[static_cast<size_t>(uni(0, 2.999))];
    std::array<const Lie*, 30> local{};
    size_t n = 0;
    for (const auto& l : habitat_->lies) if (l.screen == s && l.deep == g.deep) local[n++] = &l;
    const Lie& l = *local[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
    g.goal.x = screenX_[static_cast<size_t>(s)] + l.x + uni(-50, 50);
    const auto [lo, hi] = band(g.goal.x);
    // Midwater species use the same lies, higher in the water.
    const double raise = (hi - lo) * std::max(0.0, 0.62 - 0.5 * (sp.fracLo + sp.fracHi)) * uni(0.6, 1.5);
    g.goal.y = clampd(l.y + uni(-30, 30) - raise, lerp(lo, hi, sp.fracLo), lerp(lo, hi, sp.fracHi));
    g.goal.z = uni(sp.zLo, sp.zHi);
    g.timer = std::hypot(g.goal.x - g.centroid.x, g.goal.y - g.centroid.y) / 95.0 + (g.deep ? uni(20, 42) : uni(12, 30));
    g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
  }

  void pickLedge(Group& g, const Species& sp) {
    if (uni(0, 1) < 0.06) g.home = quietScreen();
    std::array<const Reef*, 9> local{};
    size_t n = 0;
    for (const auto& r : habitat_->reefs) if (r.screen == g.home) local[n++] = &r;
    const Reef& r = *local[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
    const double x0 = screenX_[static_cast<size_t>(g.home)];
    g.goal.x = x0 + clampd(r.cx + r.rx * uni(-1.1, 1.1), 80, kScreens[static_cast<size_t>(g.home)].w - 80);
    const auto [lo, hi] = band(g.goal.x);
    g.goal.y = lerp(lo, hi, uni(sp.fracLo, sp.fracHi));
    // A sculpin mostly just hops to the next stone.
    if (river() && screenAt(g.centroid.x) == g.home && uni(0, 1) < 0.8)
      g.goal.x = clampd(g.centroid.x + uni(-190, 190), x0 + 80, x0 + kScreens[static_cast<size_t>(g.home)].w - 80);
    g.goal.z = uni(sp.zLo, sp.zHi);
    g.timer = uni(22, 50);
    g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
  }

  // --- food ------------------------------------------------------------------------------------
  static double sandY(double z, bool portrait) {
    const double k = clampd((z - 0.45) / 0.60, 0, 1);
    return portrait ? lerp(1430, 1880, k) : lerp(1220, 1515, k);
  }
  // The river's push at a point: full near the surface, weaker toward the bed.
  double flowAt(double x, double y) const {
    if (!river()) return 0;
    const auto [lo, hi] = band(x);
    return flow_ * lerp(1.0, 0.55, smooth(0.45, 1.0, (y - lo) / (hi - lo)));
  }
  double surfaceAt(double x) const { return habitat_->surface[static_cast<size_t>(screenAt(x))]; }

  // Nymphs sink through the drift; mayflies struggle up to the film and ride it.
  void driftInsect(Pellet& p) {
    const Vec3 w = current_.at(p.x, p.y, t_) * 0.6;
    const double lateral = 9 * std::sin(p.age * 2.6 + p.flutter);
    p.vx += -1.8 * (p.vx - w.x - lateral - flowAt(p.x, p.y)) * kStep;
    p.x += p.vx * kStep;
    if (p.floats) {
      const double film = surfaceAt(p.x) + 6 + 3 * std::sin(p.age * 2.1 + p.flutter);
      p.vy += (clampd((film - p.y) * 1.4, -46, 46) - p.vy) * ease(kStep, 0.35);
    } else {
      p.vy += (17.0 + 6 * std::sin(p.age * 3.1 + p.flutter * 1.7) - 1.15 * (p.vy - w.y)) * kStep;
    }
    p.y += p.vy * kStep;
  }

  void stepPellets() {
    // Krill is lighter than pellets: it sinks slowly and flutters widely.
    const double weight = iso() ? 33.0 : 52.0, sway = iso() ? 1.7 : 1.0;
    for (auto& p : pellets_) {
      p.age += kStep;
      const bool tall = kScreens[static_cast<size_t>(screenAt(p.x))].portrait;
      const double floor = sandY(p.z, tall);
      if (p.y >= floor) {
        p.y = floor;
        p.rest += kStep;
        continue;
      }
      if (river()) { driftInsect(p); continue; }
      const Vec3 w = current_.at(p.x, p.y, t_);
      const double lateral = sway * (17 * std::sin(p.age * 3.4 + p.flutter) + 7 * std::sin(p.age * 7.9 + p.flutter * 2.3));
      p.vy += (weight - 1.15 * (p.vy - w.y)) * kStep;  // buoyancy-reduced gravity vs. drag: ~45 u/s
      p.vx += (-1.6 * (p.vx - w.x - lateral)) * kStep;
      p.x = clampd(p.x + p.vx * kStep, 4, kWorldW - 4);
      p.y += p.vy * kStep;
    }
    std::erase_if(pellets_, [](const Pellet& p) { return p.rest > 14 || p.age > 60 || p.x < 2 || p.x > kWorldW - 2; });
  }

  // --- angler ----------------------------------------------------------------------------------
  // Drawn body length grows toward the viewer; the snout sits 0.42 of it ahead of the centre.
  static double drawn(const Fish& f) { return f.size * lerp(0.96, 1.22, clampd((f.pos.z - 0.45) / 0.6, 0, 1)); }
  static Vec3 mouth(const Fish& f) {
    const Vec3 h = heading(f);
    const double r = drawn(f) * 0.40;
    return {f.pos.x + h.x * r, f.pos.y + h.y * r, f.pos.z};
  }
  Fish& taker() { return fish_[static_cast<size_t>(rig_.taker)]; }
  void enter(Rig::St st, double dur) { rig_.st = st; rig_.age = 0; rig_.dur = dur; }

  // Nearest grouper to a point; one that is out of the water does not count.
  int nearestKue(double x, double y, double* dist = nullptr) const {
    int best = -1;
    double bestD = 1e9;
    for (size_t i = 0; i < fish_.size(); ++i) {
      if (fish_[i].sp != kKue || fish_[i].away > 0) continue;
      const double d = std::hypot(fish_[i].pos.x - x, fish_[i].pos.y - y);
      if (d < bestD) { bestD = d; best = static_cast<int>(i); }
    }
    if (dist) *dist = bestD;
    return best;
  }

  void startRig() {
    switch (habitat_->lure) {
      case Lure::Aoriika: return lowerSquid();
      case Lure::DryFly: return castDryFly();
      case Lure::StreamerFly: return castStreamer();
      case Lure::None: return;
    }
  }

  void lowerSquid() {
    auto reach = [&](int s) {
      const auto k = static_cast<size_t>(s);
      double d = 0;
      nearestKue(screenX_[k] + kScreens[k].w * 0.5, 1300, &d);
      return d;
    };
    // Picard's tall drop-off is favoured. Together with the switch below this comes to about 60 %.
    int s = uni(0, 1) < 0.45 ? 2 : 1;
    const int other = 3 - s;
    if (reach(s) > 1150 && reach(other) < 850) s = other;  // drop it where a grouper can smell it
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double x0 = screenX_[static_cast<size_t>(s)];
    rig_ = Rig{};
    rig_.lure = Lure::Aoriika;
    rig_.screen = s;
    rig_.taker = nearestKue(x0 + def.w * 0.5, 1300);
    const Fish& k = taker();

    // A cast's length away from the grouper, on whichever side has room.
    const double lo = x0 + def.w * 0.22, hi = x0 + def.w * (def.portrait ? 0.66 : 0.80);
    const double gap = uni(400, 580);
    const bool left = k.pos.x - gap >= lo, right = k.pos.x + gap <= hi;
    double x = left && (!right || uni(0, 1) < 0.5) ? k.pos.x - gap : right ? k.pos.x + gap : uni(lo, hi);
    rig_.tx = clampd(x, lo, hi);
    rig_.ty = def.y;
    rig_.x = rig_.tx;
    rig_.y = rig_.ty;
    rig_.depth = clampd(k.pos.y - uni(40, 150), def.portrait ? 1080 : 1060, def.portrait ? 1380 : 1220);
    rig_.bait = true;
    enter(Rig::St::Dropping, 3.2);
    moment(Moment::Kind::Splash, rig_.tx, rig_.ty);
    moment(Moment::Kind::Ripple, rig_.tx, rig_.ty + 24);
  }

  void stepRig() {
    using St = Rig::St;
    if (!hasAngler()) return;
    for (auto& f : fish_) if (f.away > 0 && (f.away -= kStep) <= 0) returnFromSea(f);
    Rig& r = rig_;
    r.age += kStep;
    if (!r.active()) {
      rigTimer_ -= kStep;
      if (r.st == St::Cooldown && r.age >= r.dur) enter(St::Idle, 0);
      if (rigTimer_ <= 0) startRig();
      return;
    }
    if (r.fly()) return stepFly();

    const double frantic = r.st == St::Dangling ? 2.6 : 1.7;
    r.phase = std::fmod(r.phase + kTau * frantic * (1.0 + 0.35 * std::sin(r.age * 2.1)) * kStep, kTau);
    Fish& k = taker();
    switch (r.st) {
      case St::Dropping:
      case St::Dangling: {
        const double p = r.st == St::Dropping ? clampd(r.age / r.dur, 0, 1) : 1.0;
        const double sink = 1.0 - std::pow(1.0 - p, 1.7);
        const Vec3 w = current_.at(r.tx, r.y, t_);
        // The deeper it hangs, the further the current swings it; the squid tugs on top of that.
        const double sway = sink * (26 * std::sin(t_ * 0.9) + 0.9 * clampd(w.x, -40, 40));
        const double tug = r.st == St::Dangling ? 7 * std::sin(r.phase) + 5 * std::sin(t_ * 7.3) : 0;
        r.x += (r.tx + sway + tug - r.x) * ease(kStep, 0.18);
        r.y = lerp(r.ty, r.depth, sink) + (r.st == St::Dangling ? 9 * std::sin(t_ * 1.7) + 0.5 * tug : 0);
        r.tension = r.st == St::Dropping ? 0.12 : 0.24 + 0.08 * std::sin(r.phase);
        if (r.st == St::Dropping) {
          if (p >= 1) enter(St::Dangling, uni(4.0, 5.4));
          break;
        }
        const Vec3 m = mouth(k);
        const Vec3 to{r.x - m.x, r.y - m.y, 0};
        const double d = to.len(), facing = heading(k).x * to.x + heading(k).y * to.y;
        const bool ready = d < 160 && (facing > 0.5 * d || d < 60);
        if (r.age >= r.dur && (ready || (r.age > 12 && d < 320))) enter(St::Strike, 0.5);
        else if (r.age > 25) endRig();  // nobody bit: the angler reels in
        break;
      }
      case St::Strike:
        if (!r.bait && r.age >= r.dur) {
          enter(St::Fighting, uni(5.5, 7.5));
          r.runTimer = 0;
          r.splashTimer = 0.35;
        }
        break;
      case St::Fighting:
        r.splashTimer -= kStep;
        if (r.splashTimer <= 0) {
          moment(Moment::Kind::Ripple, r.x, r.y);
          moment(Moment::Kind::Struggle, k.pos.x, k.pos.y);
          r.splashTimer = uni(0.75, 1.25);
        }
        if (r.age < r.dur) break;
        if (r.landing) {
          enter(St::Landed, 3.5);
        } else {
          r.sx = r.x; r.sy = r.y;
          r.tension = 1;
          enter(St::BrokeOff, 2.5);
          moment(Moment::Kind::Ripple, r.x, r.y);
          moment(Moment::Kind::Struggle, k.pos.x, k.pos.y);
        }
        break;
      case St::Landed:
        if (!r.breached && r.y < r.ty + 50) {
          r.breached = true;
          moment(Moment::Kind::Splash, r.x, r.ty + 10);
          moment(Moment::Kind::Ripple, r.x, r.ty + 40);
        }
        if (r.age >= r.dur) {
          k.away = 3.0;
          k.pos.y = -900;
          k.vel = {};
          endRig();
        }
        break;
      case St::BrokeOff: {
        // The slack end whips upward and flutters back to the angler.
        r.tension = r.age < 0.10 ? 1.0 : 0.0;
        const double up = 1.0 - std::exp(-r.age * 1.9);
        r.y = lerp(r.sy, r.ty + 30, up);
        r.x = lerp(r.sx, r.tx, up) + 46 * std::sin(r.age * 8.5) * std::exp(-r.age * 0.9);
        if (r.age >= r.dur) endRig();
        break;
      }
      case St::Idle:
      case St::Cooldown: break;
    }
  }

  // --- fly fishing -----------------------------------------------------------------------------
  // Rolls a species by its weight, then takes one of its fish near the middle of a monitor.
  int pickTaker(int s) {
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double cx = screenX_[static_cast<size_t>(s)] + def.w * 0.5, cy = def.y + def.h * 0.55;
    double roll = uni(0, 1);
    int want = 0;
    for (size_t i = 0; i < habitat_->species.size(); ++i) {
      const double q = habitat_->species[i].quarry;
      if (q <= 0) continue;
      want = static_cast<int>(i);
      if ((roll -= q) < 0) break;
    }
    int best = -1;
    double bestScore = 1e18;
    for (size_t i = 0; i < fish_.size(); ++i) {
      const Fish& f = fish_[i];
      if (f.sp != want) continue;
      const double away = screenAt(f.pos.x) == s ? 0 : 700;
      const double score = (std::hypot(f.pos.x - cx, f.pos.y - cy) + away) * uni(0.6, 1.4);
      if (score < bestScore) { bestScore = score; best = static_cast<int>(i); }
    }
    return best;
  }
  double upstream() const { return flow_ > 0 ? -1.0 : 1.0; }

  void castDryFly() {
    int s = uni(0, 1) < 0.55 ? 2 : 1;
    const int k = pickTaker(s);
    const Fish& f = fish_[static_cast<size_t>(k)];
    if (const int there = screenAt(f.pos.x); there != 0) s = there;  // cast where the fish is
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double x0 = screenX_[static_cast<size_t>(s)], up = upstream();
    rig_ = Rig{};
    rig_.lure = Lure::DryFly;
    rig_.screen = s;
    rig_.taker = k;
    // Presented above the fish, with room to drift; clear of the white water under picard's fall.
    double lo = x0 + def.w * 0.10, hi = x0 + def.w * (def.portrait ? 0.60 : 0.88);
    (up > 0 ? lo : hi) += up * def.w * (def.portrait ? 0.32 : 0.30);
    rig_.x = clampd(f.pos.x + up * uni(90, 220), lo, hi);
    rig_.tx = clampd(rig_.x - up * uni(210, 300), x0 + 40, x0 + def.w - 40);  // the angler wades downstream of it
    rig_.ty = def.y;
    rig_.y = rig_.ty - 10;
    rig_.depth = habitat_->surface[static_cast<size_t>(s)] + uni(-6, 12);
    rig_.z = 0.90;
    rig_.bait = true;
    enter(Rig::St::Dropping, 1.7);
  }

  void castStreamer() {
    const int k = pickTaker(uni(0, 1) < 0.6 ? 2 : 1);
    const Fish& f = fish_[static_cast<size_t>(k)];
    const int s = screenAt(f.pos.x);
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double x0 = screenX_[static_cast<size_t>(s)], x1 = x0 + def.w;
    rig_ = Rig{};
    rig_.lure = Lure::StreamerFly;
    rig_.screen = s;
    rig_.taker = k;
    // It lands ahead of the fish and is stripped away from it, toward the side with more water.
    const double dir = f.pos.x < 0.5 * (x0 + x1) ? 1 : -1, x = f.pos.x + dir * uni(240, 360);
    rig_.from = dir;
    rig_.x = dir > 0 ? clampd(x, x0 + 160, x1 - 560) : clampd(x, x0 + 560, x1 - 160);
    rig_.tx = clampd(rig_.x + dir * uni(620, 800), x0 + 60, x1 - 60);
    rig_.ty = def.y;
    rig_.y = rig_.ty - 10;
    rig_.depth = clampd(f.pos.y + uni(-70, 50), 960, 1240);
    rig_.z = 0.88;
    rig_.bait = true;
    enter(Rig::St::Dropping, 3.0);
  }

  void stepFly() {
    using St = Rig::St;
    using Kind = Moment::Kind;
    Rig& r = rig_;
    Fish& k = taker();
    const bool dry = r.lure == Lure::DryFly;
    const auto s = static_cast<size_t>(r.screen);
    const auto& def = kScreens[s];
    const double x0 = screenX_[s], x1 = x0 + def.w;
    const double film = dry ? r.depth : habitat_->surface[s];
    constexpr double kTouch = 0.30;  // seconds the cast needs to reach the water
    const Vec3 m = mouth(k);
    const double gap = std::hypot(r.x - m.x, r.y - m.y);

    const double pulse = dry ? 0.5 : 0.8 + 2.4 * clampd(r.sx / 330, 0, 1);
    if (r.bait) r.phase = std::fmod(r.phase + kTau * pulse * kStep, kTau);

    // A dry fly is only ever carried by the water; the rod tip follows it.
    auto drift = [&] {
      const Vec3 w = current_.at(r.x, film, t_);
      r.x += (flow_ + 0.35 * w.x) * kStep;
      r.y = film + 3.0 * std::sin(t_ * 2.9) + 1.5 * std::sin(t_ * 5.3 + 1.0);
      r.tx = clampd(r.tx + flow_ * 0.92 * kStep, x0 + 30, x1 - 30);
    };
    auto slack = [&](double start, double pace, double whip) {  // the freed fly follows the line out of the water
      const double age = std::max(0.0, r.age - start), up = 1.0 - std::exp(-age * pace);
      r.y = lerp(r.sy, r.ty - 60, up);
      r.x = lerp(r.sx, r.tx, up) + whip * std::sin(age * 8.5) * std::exp(-age * 0.9);
      r.tension += (0.25 - r.tension) * ease(kStep, 0.10);
    };

    switch (r.st) {
      case St::Dropping: {
        r.tension = 0.12;
        if (r.age < kTouch) { r.y = lerp(r.ty - 10, film, r.age / kTouch); break; }
        if (!r.breached) {
          r.breached = true;
          moment(Kind::FlyCast, r.x, film);
          moment(Kind::Ripple, r.x, film);
        }
        if (dry) {
          drift();
        } else {
          const double p = clampd((r.age - kTouch) / (r.dur - kTouch), 0, 1);
          r.y = lerp(film, r.depth, 1.0 - std::pow(1.0 - p, 1.5));
          r.x += (flow_ * 0.35 * (1 - p) + r.from * 26) * kStep;
        }
        if (r.age < r.dur) break;
        if (dry) r.from = std::max(130.0, k.pos.y - film);
        r.sx = 0;
        r.pause = 0.35;
        enter(St::Dangling, dry ? uni(3.4, 4.8) : uni(4.6, 6.4));
        break;
      }
      case St::Dangling: {
        if (dry) {
          drift();
          r.tension = 0.10;
          const bool under = std::abs(m.x - r.x) < 95 && m.y - r.y < 150;
          if ((r.age >= r.dur && under) || (r.age > 7.5 && gap < 600)) enter(St::Strike, 0.5);
          else if (r.age > 13 || r.x < x0 + 40 || r.x > x1 - 40) endRig();  // refused: the angler picks it up
          break;
        }
        stripStreamer(x0, x1);
        // Predators commit when the prey falters, so the take always comes in a pause.
        const bool falters = r.strip <= 0 && r.sx < 45;
        if (falters && ((r.age >= r.dur && gap < 330) || (r.age > r.dur + 5 && gap < 620))) enter(St::Strike, 0.6);
        else if (r.age > 20) endRig();
        break;
      }
      case St::Strike:
        if (r.bait) {
          if (dry) drift();
          else { r.sx *= std::exp(-kStep * 8); r.y += 16 * kStep; }
        } else if (r.age >= r.dur) {
          enter(St::Fighting, dry ? uni(4.5, 6.0) : uni(6.0, 7.0));
          r.runTimer = 0;
          r.splashTimer = 0.4;
        }
        break;
      case St::Fighting:
        r.splashTimer -= kStep;
        if (r.splashTimer <= 0) {
          moment(Kind::Struggle, k.pos.x, k.pos.y);
          if (r.y < habitat_->surface[s] + 170) moment(Kind::Ripple, r.x, r.y);
          r.splashTimer = dry ? uni(0.8, 1.4) : uni(0.7, 1.2);
        }
        if (r.age < r.dur) break;
        r.sx = r.x; r.sy = r.y;
        if (r.landing) { enter(St::Landed, 3.8); break; }
        enter(St::BrokeOff, 2.6);
        r.bait = true;
        moment(Kind::Struggle, k.pos.x, k.pos.y);
        break;
      case St::Landed:
        if (!r.bait && r.age >= kRelease) {  // the barbless hook slips out
          r.bait = true;
          r.sx = r.x; r.sy = r.y;
          moment(Kind::Ripple, r.x, r.y);
        }
        if (r.bait) slack(kRelease, 2.0, 0);
        else r.tension += (0.55 - r.tension) * ease(kStep, 0.4);
        if (r.age >= r.dur) endRig();
        break;
      case St::BrokeOff:
        slack(0, 1.9, 40);
        if (r.age >= r.dur) endRig();
        break;
      case St::Idle:
      case St::Cooldown: break;
    }
  }
  static constexpr double kRelease = 1.3;  // seconds a beaten fish is held before it is let go

  // Strip and pause: a short smooth pull, then the feathers breathe while the fly sinks back.
  void stripStreamer(double x0, double x1) {
    constexpr double kPull = 0.44;
    Rig& r = rig_;
    const double end = r.from > 0 ? std::min(r.tx, x1) - 110 : std::max(r.tx, x0) + 110;
    const double room = (end - r.x) * r.from;
    double v = 0;
    if (r.strip > 0) {
      v = 350 * std::sin(kPi * (1.0 - r.strip / kPull)) * smooth(0, 90, room);
      if ((r.strip -= kStep) <= 0) r.pause = uni(0.60, 1.05);
    } else if ((r.pause -= kStep) <= 0 && room > 40) {
      r.strip = kPull;
    }
    r.sx += (v - r.sx) * ease(kStep, r.strip > 0 ? 0.05 : 0.13);
    const double lift = r.sx * uni(0.26, 0.34) - 30.0 * (1.0 - clampd(r.sx / 200, 0, 1));
    r.x += r.from * r.sx * kStep;
    r.y = clampd(r.y - lift * kStep, 920, 1300);
    r.tension += (0.20 + 0.42 * clampd(r.sx / 330, 0, 1) - r.tension) * ease(kStep, 0.06);
  }

  // Everything the fish does around a fly except the fight itself.
  void playFly(size_t i) {
    using St = Rig::St;
    Fish& f = fish_[i];
    Rig& r = rig_;
    const bool dry = r.lure == Lure::DryFly;
    const double wat = flowAt(f.pos.x, f.pos.y), len = drawn(f), up = upstream();
    const double facing = std::cos(f.yaw) >= 0 ? 1 : -1;
    const auto yawTo = [](double side) { return side >= 0 ? 0.0 : kPi; };
    double wantYaw = yawTo(facing), turn = 3.2, wantPitch = 0, shake = 0, tau = 0.25, beat = 0;
    Vec3 want, vel = f.vel;

    if (r.st == St::Dropping || r.st == St::Dangling) {
      const double p = r.st == St::Dropping ? 0 : clampd(r.age / r.dur, 0, 1);
      Vec3 spot;
      if (dry) {
        // Drops back with the current under the fly, nose upstream, inspecting it while it rises.
        const double under = r.st == St::Dropping ? f.pos.y - r.depth : lerp(r.from, 92, smooth(0.08, 0.95, p));
        spot = {r.x - up * (len * 0.40 + 24), r.depth + under, 0};
        const double dx = spot.x - f.pos.x;
        want = {clampd(flow_ + dx * 1.5, -260, 260), clampd((spot.y - f.pos.y) * 1.6, -150, 110), 0};
        wantYaw = yawTo(std::abs(dx) > 230 ? dx : up);
      } else {
        const double back = lerp(240, 105, smooth(0, 0.95, p));
        spot = {r.x - r.from * (back + len * 0.42), r.y + 22, 0};
        const double dx = spot.x - f.pos.x;
        want = {clampd(dx * 1.3, -340, 340), clampd((spot.y - f.pos.y) * 1.3, -150, 150), 0};
        wantYaw = yawTo(std::abs(dx) > 200 ? dx : r.from);
        tau = 0.32;
      }
      // A fish has to turn before it can swim the other way.
      if (std::cos(wantYaw) * facing < 0) want.x = lerp(want.x, wat, 0.7);
      vel += (want - vel) * ease(kStep, tau);
      wantPitch = clampd(std::atan2(-vel.y, std::max(50.0, std::abs(vel.x - wat))), -0.5, 0.75);
      f.speed = std::hypot(vel.x - wat, vel.y);
    } else if (r.st == St::Strike && r.bait) {
      const Vec3 m = mouth(f);
      const Vec3 to{r.x - m.x, r.y - m.y, 0};
      f.speed = std::min(dry ? 720.0 : 1000.0, std::max(f.speed, 130.0) + (dry ? 2100 : 2800) * kStep);
      if (std::abs(to.x) > 40) wantYaw = yawTo(to.x);
      turn = 7;
      wantPitch = clampd(std::atan2(-to.y, std::abs(to.x) + 30), -0.7, 1.1);
      vel = to.unit() * f.speed + Vec3{dry ? flow_ : 0.0, 0, 0};
      beat = 4.4;
      if (to.len() <= f.speed * kStep + 9) {
        r.bait = false;
        r.landing = uni(0, 1) < 0.6;
        r.tension = 1;
        r.line = std::hypot(m.x - r.tx, m.y - r.ty);
        r.age = std::min(r.age, 0.05);  // leave time to see the take before the fight
        moment(Moment::Kind::FlyTake, r.x, r.y, !dry);
        moment(Moment::Kind::Ripple, r.x, r.y);
        if (!dry) moment(Moment::Kind::Struggle, r.x, r.y);
        vel = vel * 0.55;
      }
    } else if (r.st == St::Strike) {
      // Feels the hook: rolls over at the top and dives, or shakes its head where it is.
      vel += (Vec3{facing * 150, dry ? 190.0 : 40.0, 0} - vel) * ease(kStep, 0.16);
      wantPitch = dry ? -0.55 : 0.1;
      shake = 0.8;
      beat = 4.0;
    } else if (r.st == St::Landed && !r.bait) {
      // Beaten: led to the surface and held there, gills working.
      const double film = habitat_->surface[static_cast<size_t>(r.screen)];
      want = {clampd((r.tx - f.pos.x) * 0.8, -110, 110), clampd((film + 60 + 0.12 * f.size - f.pos.y) * 1.6, -170, 90), 0};
      vel += (want - vel) * ease(kStep, 0.30);
      wantPitch = 0.22;
      shake = 0.25 * std::exp(-r.age * 1.2);
      beat = 1.3;
      f.speed = 40;
    } else {
      // Free again: a few unhurried strokes back down, or a bolt for cover if the hook pulled out.
      const bool calm = r.st == St::Landed;
      const double u = calm ? r.age - kRelease : r.age;
      const double hi = band(f.pos.x).second;
      const double go = calm ? lerp(30, 105, smooth(0, 1.1, u)) : lerp(330, 100, smooth(0.2, 2.0, u));
      const double sink = (calm ? 125 * smooth(0.05, 0.8, u) : lerp(230, 60, smooth(0.2, 1.8, u))) * smooth(hi - 20, hi - 220, f.pos.y);
      const double ahead = f.pos.x + facing * 260;
      if (ahead < 0 || ahead > kWorldW) wantYaw = yawTo(-facing);  // the river ends here: turn back
      vel += (Vec3{facing * go * std::abs(std::cos(f.yaw)) + wat, sink, 0} - vel) * ease(kStep, calm ? 0.35 : 0.12);
      wantPitch = clampd(std::atan2(-sink, go + 40), -0.6, 0);
      f.speed = std::hypot(vel.x - wat, vel.y);
    }
    const auto& sp = spec(f);
    if (beat <= 0) beat = clampd(f.speed / (sp.stride * f.size), sp.idleBeat, 4.2);
    propel(f, vel, wantYaw, turn, wantPitch, shake, beat);
  }

  void endRig() {
    if (rig_.taker >= 0) { Fish& k = taker(); k.urge = 0; k.agility = 1; }
    rig_.taker = -1;
    rig_.bait = false;
    enter(Rig::St::Cooldown, 6);
    rigTimer_ = uni(habitat_->restLo, habitat_->restHi);
  }

  // A landed grouper's place is taken by one cruising in from the far side.
  void returnFromSea(Fish& f) {
    const bool fromLeft = rig_.tx > kWorldW / 2;
    f.pos.x = fromLeft ? -f.size * 0.74 : kWorldW + f.size * 0.74;
    const auto [lo, hi] = band(f.pos.x);
    f.pos.y = lerp(lo, hi, 0.66);
    f.pos.z = 0.86;
    f.yaw = fromLeft ? 0 : kPi;
    f.yawRate = f.pitch = f.bend = 0;
    f.turnLatch = 0;
    f.away = 0;
    f.speed = 110;
    f.transit = true;
    Group& g = groups_[static_cast<size_t>(f.group)];
    pickLair(g, spec(f));
    g.timer = 60;
  }

  // The grouper has noticed the squid: it turns, closes in, holds, and only then commits.
  void stalk(size_t i) {
    Fish& f = fish_[i];
    const Rig& r = rig_;
    if (r.st == Rig::St::BrokeOff) {  // free again: straight home, fast
      const Lair& l = r.screen == 2 ? kLairs[5] : kLairs[3];
      const Vec3 to{screenX_[static_cast<size_t>(r.screen)] + l.x - f.pos.x, l.y - f.pos.y, 0};
      steer_[i] = to.unit() * (3.0 * smooth(20, 160, to.len())) + heading(f) * 0.8;
      steer_[i].z += clampd((0.74 - f.pos.z) * 4.0, -0.6, 0.6);
      f.urge = lerp(310, 60, smooth(0.2, 2.5, r.age));
      f.agility = 2.6;
      return;
    }
    const Vec3 m = mouth(f);
    const Vec3 to{r.x - m.x, r.y + 14 - m.y, 0};
    const double d = std::max(1.0, to.len());
    const Vec3 h = heading(f);
    const double align = clampd((h.x * to.x + h.y * to.y) / d, -1, 1);
    steer_[i] = Vec3{to.x / d, to.y / d * 1.15, 0} * 3.0;
    steer_[i].z += clampd((r.z - f.pos.z) * 5.0, -0.8, 0.8);
    const bool dangling = r.st == Rig::St::Dangling;
    const bool waiting = !dangling || r.age < r.dur;
    const double hold = waiting ? 200 : 40;
    const double left = std::max(1.0, (dangling ? r.dur + 0.8 - r.age : r.dur - r.age + 4.5));
    double v = clampd((d - hold) / left, waiting ? 9 : 85, 215);
    v *= 0.30 + 0.70 * std::max(0.0, align);
    f.urge = std::max(8.0, v);
    f.agility = 1.9;
  }

  // How hard the fish on this tackle pulls, and how far it runs.
  struct Pull { double runLo, runHi, spanLo, spanHi, power, turn, beat; };
  const Pull& pull() const {
    static constexpr Pull kGrouper{0.9, 1.7, 190, 360, 250, 3.4, 3.3}, kTrout{0.6, 1.2, 150, 400, 330, 5.2, 4.3},
        kTaimen{1.0, 1.8, 230, 460, 370, 3.4, 2.9};
    return rig_.lure == Lure::DryFly ? kTrout : rig_.lure == Lure::StreamerFly ? kTaimen : kGrouper;
  }

  // From the lunge until the fish is lifted out, the line and the fish move as one system.
  void fight(size_t i) {
    using St = Rig::St;
    Fish& f = fish_[i];
    Rig& r = rig_;
    const auto s = static_cast<size_t>(r.screen);
    const auto& def = kScreens[s];
    const double x0 = screenX_[s];
    double beat = 3.0, wantYaw = f.yaw, turn = 3.4, wantPitch = 0, shake = 0;
    Vec3 vel = f.vel;

    if (r.st == St::Strike) {
      const Vec3 m = mouth(f);
      const Vec3 to{r.x - m.x, r.y - m.y, 0};
      const double d = to.len();
      f.agility = 1;
      if (r.bait) {
        // Lunge: explosive acceleration straight at the squid.
        f.speed = std::min(1050.0, std::max(f.speed, 150.0) + 2900 * kStep);
        wantYaw = to.x >= 0 ? 0 : kPi;
        if (std::abs(to.x) < 30) wantYaw = std::cos(f.yaw) >= 0 ? 0 : kPi;
        turn = 7;
        wantPitch = std::atan2(-to.y, std::abs(to.x) + 30);
        vel = to.unit() * f.speed;
        if (d <= f.speed * kStep + 9) {
          r.bait = false;
          r.landing = uni(0, 1) < 0.5;
          r.tension = 1;
          r.line = std::hypot(m.x - r.tx, m.y - r.ty);
          r.age = std::min(r.age, 0.30);  // leave time to feel the weight before the fight
          moment(Moment::Kind::Strike, r.x, r.y);
          moment(Moment::Kind::Ripple, r.x, r.y);
          moment(Moment::Kind::Struggle, r.x, r.y);
          vel = vel * 0.6;
        }
      } else {
        vel = vel * std::exp(-kStep * 7.0);
        shake = 0.7;
      }
      beat = 4.2;
    } else if (r.st == St::Fighting) {
      const double p = clampd(r.age / r.dur, 0, 1);
      const Pull& style = pull();
      const double film = habitat_->surface[s];
      r.runTimer -= kStep;
      if (r.runTimer <= 0) {
        // Another run for the rocks, usually toward the other side.
        if (uni(0, 1) < 0.8) r.runSide = -r.runSide;
        r.runTimer = uni(style.runLo, style.runHi);
        r.run.x = clampd(r.tx + r.runSide * uni(style.spanLo, style.spanHi), x0 + 180, x0 + def.w - 180);
        r.run.y = r.lure == Lure::DryFly        ? film + uni(170, def.portrait ? 560 : 400)
                  : r.lure == Lure::StreamerFly ? uni(900, 1300)
                  : def.portrait                ? uni(1480, 1680)
                                                : uni(1300, 1420);
      }
      const double gain = r.landing ? std::pow(p, 1.5) : 0.25 * std::sin(p * kPi);
      const double brink = r.fly() ? film + 95 : r.ty + (def.portrait ? 760 : 330);  // where a beaten fish ends up
      const double floorY = lerp(r.run.y, brink, gain);
      const Vec3 to{r.run.x - f.pos.x, floorY - f.pos.y, 0};
      wantYaw = to.x >= 0 ? 0.12 * std::sin(r.age * 5) : kPi - 0.12 * std::sin(r.age * 5);
      wantPitch = clampd(std::atan2(-to.y, std::abs(to.x) + 60), -0.85, 0.6);
      const double power = style.power * (0.72 + 0.42 * std::sin(r.age * 4.3)) * lerp(1.0, 0.72, r.landing ? p : 0);
      f.speed += (power - f.speed) * ease(kStep, 0.16);
      const Vec3 h = heading(f);
      const Vec3 m = mouth(f);
      const Vec3 up{r.tx - m.x, r.ty - m.y, 0};
      const double over = up.len() - r.line;
      Vec3 want{h.x * f.speed, h.y * f.speed + (to.y > 0 ? 60 : -60) * smooth(20, 200, std::abs(to.y)), 0};
      if (over > 0) want += up.unit() * std::min(460.0, over * 7.0);
      vel += (want - vel) * ease(kStep, 0.12);
      vel.z = 0;
      // The drag slips under load; the angler wins back line whenever he can.
      r.line = std::max(r.fly() ? 110.0 : def.portrait ? 640.0 : 290.0, r.line + (std::max(0.0, over) * 0.8 - (r.landing ? lerp(20, 190, p) : 28)) * kStep);
      r.tension += (clampd(0.84 + over / 260.0, 0.82, 1.0) - r.tension) * ease(kStep, 0.08);
      shake = 0.55 + 0.45 * std::sin(r.age * 2.3) * std::sin(r.age * 2.3);
      r.tx += clampd(m.x - r.tx, -70, 70) * 0.5 * kStep;
      r.tx = clampd(r.tx, x0 + def.w * 0.14, x0 + def.w * 0.86);
      beat = style.beat;
      turn = style.turn;
    } else {
      // Landed: lifted steadily, still shaking its head.
      const double out = r.ty - f.size * 0.85;
      const double left = std::max(0.12, r.dur - 0.25 - r.age);
      const double lift = std::min(620.0, (f.pos.y - out) / left) * (0.90 + 0.22 * std::sin(r.age * 6.0));
      const double side = std::cos(f.yaw) >= 0 ? 1 : -1;
      const Vec3 want{clampd((r.tx - mouth(f).x) * 1.6, -120, 120) + side * 14, -std::max(0.0, lift), 0};
      vel += (want - vel) * ease(kStep, 0.22);
      vel.z = 0;
      wantYaw = side > 0 ? 0 : kPi;
      wantPitch = 1.05;
      f.speed = 200;
      r.tension = 1;
      shake = lerp(0.8, 0.45, r.age / r.dur);
      beat = 2.7;
    }

    propel(f, vel, wantYaw, turn, wantPitch, shake, beat);
  }

  // Moves a fish that is on the line, or fixed on the lure, by velocity instead of by steering.
  void propel(Fish& f, const Vec3& vel, double wantYaw, double turn, double wantPitch, double shake, double beat) {
    Rig& r = rig_;
    const auto s = static_cast<size_t>(r.screen);
    const auto& def = kScreens[s];
    const double x0 = screenX_[s];
    const double wag = std::sin(f.phase);
    f.yawRate += (clampd(wrapPi(wantYaw - f.yaw) * 5.0, -turn, turn) - f.yawRate) * ease(kStep, 0.10);
    f.yaw = wrapPi(f.yaw + (f.yawRate + shake * 1.5 * std::cos(f.phase)) * kStep);
    f.pitch += (wantPitch - f.pitch) * ease(kStep, 0.14);
    f.phase = std::fmod(f.phase + kTau * beat * kStep, kTau);
    f.bend += (clampd(shake * 0.95 * wag + f.yawRate * 0.10, -1, 1) - f.bend) * ease(kStep, 0.03);
    f.effort = 2;

    const Vec3 old = f.pos;
    // Stay on the angler's monitor; a fish hooked while crossing its edge is drawn in, not snapped in.
    const double xl = x0 + f.size * 0.42, xr = x0 + def.w - f.size * 0.42, yb = band(f.pos.x).second - 20;
    f.pos.x += vel.x * kStep;
    if (r.fly()) f.pos.x = clampd(f.pos.x, -f.size * 0.6, kWorldW + f.size * 0.6);
    if (!r.fly() || r.on()) f.pos.x = clampd(f.pos.x, std::min(xl, old.x + 160 * kStep), std::max(xr, old.x - 160 * kStep));
    f.pos.y = std::min(f.pos.y + vel.y * kStep, std::max(yb, old.y - 60 * kStep));
    if (r.fly()) f.pos.y = std::max(f.pos.y, std::min(habitat_->surface[s] + 14, old.y + 200 * kStep));
    f.pos.z += clampd((0.90 - f.pos.z) * 2.5, -0.2, 0.2) * kStep;
    f.vel = {(f.pos.x - old.x) / kStep, (f.pos.y - old.y) / kStep, 0};
    if (r.on()) {
      const Vec3 m = mouth(f);
      r.x = m.x; r.y = m.y; r.z = f.pos.z;
    }
  }

  // --- fish ------------------------------------------------------------------------------------
  void stepFish() {
    const size_t n = fish_.size();
    steer_.assign(n, Vec3{});
    hunting_.assign(n, 0.0);
    flock();
    const size_t taker = rig_.active() && rig_.taker >= 0 ? static_cast<size_t>(rig_.taker) : n;
    const bool noticed = rig_.st != Rig::St::Dropping || rig_.age > (rig_.lure == Lure::DryFly ? 0.6 : 1.1);
    for (size_t i = 0; i < n; ++i) {
      if (fish_[i].away > 0) continue;
      if (i == taker && noticed) { if (!rig_.hooked() && !rig_.fly()) stalk(i); }
      else guide(i);
    }
    for (size_t i = 0; i < n; ++i) {
      if (fish_[i].away > 0) continue;
      if (i == taker && noticed && rig_.fly() && rig_.st != Rig::St::Fighting) playFly(i);
      else if (i == taker && rig_.hooked()) fight(i);
      else swim(i);
    }
  }

  struct Acc { Vec3 sep, ali, coh; double wAli = 0, wCoh = 0; };

  // Separation for everyone, alignment + cohesion inside each schooling group.
  void flock() {
    const size_t n = fish_.size();
    auto& acc = flockAcc_;
    acc.assign(n, Acc{});
    for (size_t i = 0; i < n; ++i) {
      for (size_t j = i + 1; j < n; ++j) {
        const Fish &a = fish_[i], &b = fish_[j];
        // Depth counts for less than its true distance: overlap on screen is what reads as a collision.
        const Vec3 d{b.pos.x - a.pos.x, b.pos.y - a.pos.y, (b.pos.z - a.pos.z) * kDepthUnits * 0.36};
        if (std::abs(d.x) > 520 || std::abs(d.y) > 520) continue;
        const double dist = std::max(1.0, d.len());
        const bool mates = a.group == b.group;
        const double room = (a.size + b.size) * (mates ? 0.52 : 0.68);
        if (dist < room) {
          const double push = (room - dist) / room;
          const Vec3 dir{d.x / dist * 0.8, d.y / dist * 1.25, d.z / dist};
          const double ab = b.size / (a.size + b.size);  // the smaller fish yields more
          acc[i].sep += dir * (-push * 2.0 * ab);
          acc[j].sep += dir * (push * 2.0 * (1 - ab));
        }
        const auto& sp = spec(a);
        if (!mates || sp.percept <= 0) continue;
        const double range = sp.percept * 0.5 * (a.size + b.size);
        if (dist > range) continue;
        const double w = 1.0 - dist / range;
        acc[i].ali += heading(b) * w; acc[i].wAli += w;
        acc[j].ali += heading(a) * w; acc[j].wAli += w;
        acc[i].coh += d; acc[i].wCoh += 1;
        acc[j].coh += d * -1.0; acc[j].wCoh += 1;
      }
    }
    for (size_t i = 0; i < n; ++i) {
      const auto& sp = spec(fish_[i]);
      Vec3 s = acc[i].sep * (sp.wSep * 2.3);
      if (acc[i].wAli > 0) s += acc[i].ali.unit() * sp.wAli;
      if (acc[i].wCoh > 0) s += acc[i].coh * (sp.wCoh / (acc[i].wCoh * fish_[i].size * sp.percept * 0.5));
      steer_[i] = s;
    }
  }
  static Vec3 heading(const Fish& f) {
    const double c = std::cos(f.pitch);
    return {c * std::cos(f.yaw), -std::sin(f.pitch), c * std::sin(f.yaw)};
  }

  void guide(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    Vec3 D = steer_[i] + heading(f) * 0.55;

    // Roaming goal shared by the group, with a personal station around it.
    const auto& g = groups_[static_cast<size_t>(f.group)];
    Vec3 toGoal{g.goal.x + f.offset.x - f.pos.x, g.goal.y + f.offset.y - f.pos.y, 0};
    if (river()) { station(f, sp, toGoal); f.ahead = toGoal.x * upstream(); }
    const double goalDist = f.goalDist = toGoal.len();
    if (f.transit) {
      f.urge = 135;
      if (goalDist < 420) { f.transit = false; f.urge = 0; }
    }
    // Fades out on arrival: the fish glides past instead of circling the spot.
    D += toGoal * (lerp(0.12, 1.0, smooth(70, 330, goalDist)) / (goalDist + 160.0));
    if (f.hold > 0) {
      // On station: nose to the current, height corrected by tilting the whole body into it.
      D = D * (1.0 - 0.75 * f.hold);
      D += Vec3{upstream() * 1.7, clampd(toGoal.y / 110.0, -0.9, 0.9), 0} * f.hold;
    }

    // Ornstein-Uhlenbeck wander keeps paths organic.
    f.wanderYaw += (-f.wanderYaw * 0.55) * kStep + gauss() * 0.42 * std::sqrt(kStep);
    f.wanderPitch += (-f.wanderPitch * 0.7) * kStep + gauss() * 0.24 * std::sqrt(kStep);
    D.x += -std::sin(f.yaw) * f.wanderYaw * 0.35;
    D.z += std::cos(f.yaw) * f.wanderYaw * 0.35;
    D.y += f.wanderPitch * 0.45;

    // Turn anticipation: judge walls and reef where the fish (and the water) will be shortly.
    const double tau = clampd(0.9 / sp.turnMax + 0.45, 0.7, 2.0);
    const Vec3 water = river() ? Vec3{} : current_.at(f.pos.x, f.pos.y, t_);
    const double ax = f.pos.x + (f.vel.x + water.x) * tau;
    const double ay = f.pos.y + (f.vel.y + water.y) * tau;

    const double margin = f.size * 0.35;
    if (ax < margin) D.x += 2.6 * std::min(1.5, (margin - ax) / 120.0);
    if (ax > kWorldW - margin) D.x -= 2.6 * std::min(1.5, (ax - kWorldW + margin) / 120.0);

    const auto [lo, hi] = band(ax);
    const double half = f.size * sp.height * 0.5;
    const double yTop = lo + half * 0.6, yBot = hi - half * 0.5;
    if (ay < yTop) D.y += 2.4 * std::min(1.6, (yTop - ay) / 90.0);
    if (ay > yBot) D.y -= 2.4 * std::min(1.6, (ay - yBot) / 90.0);

    // Reef: steer around the mass and drift toward the viewer so the body clears it in depth too.
    double lift = 0;
    const double clear = half + 26;
    for (const auto& r : habitat_->reefs) {
      const auto s = static_cast<size_t>(r.screen);
      const double cx = screenX_[s] + r.cx;
      const double ex = (ax - cx) / (r.rx + clear), ey = (ay - r.cy) / (r.ry + clear);
      const double q = std::sqrt(ex * ex + ey * ey);
      if (q > 1.25) continue;
      const double in = smooth(1.25, 0.75, q);
      lift = std::max(lift, in);
      if (sp.habit == Habit::Lair || sp.habit == Habit::Bottom || sp.habit == Habit::Stream) { lift *= 0.4; continue; }  // at home among the rocks
      const double behind = smooth(kReefFront + 0.06, kReefFront - 0.10, f.pos.z);
      if (behind <= 0) continue;
      // picard's wall spans the whole column; there, clearing it in depth matters more than going around.
      const double k = in * behind * (kScreens[s].portrait ? 0.7 : 1.9);
      const double nl = std::max(0.05, q);
      D.x += ex / nl * k * 0.7;
      D.y += ey / nl * k * (kScreens[s].portrait ? 0.3 : 1.0);
    }

    // Depth station keeping (raised in front of the reef).
    const double zHi = std::min(1.05, sp.zHi + 0.26 * lift);
    const double zWant = clampd(lerp(f.zHome, g.goal.z, 0.35) + f.offset.z * 0.5 + 0.30 * lift, sp.zLo, zHi);
    D.z = D.z * 0.55 + clampd((zWant - f.pos.z) * 4.0, -0.9, 0.9);

    hunt(i, D);

    // Nobody lingers near a big fish that is about to strike or fighting for its life.
    if (rig_.active() && rig_.taker >= 0 && rig_.st != Rig::St::BrokeOff && (rig_.st != Rig::St::Dropping || rig_.age > 1.1)) {
      const Fish& k = fish_[static_cast<size_t>(rig_.taker)];
      // Keep clear of it and of the spot it is staring at. A rising trout frightens nobody.
      const bool trout = rig_.lure == Lure::DryFly;
      const double fear = trout ? (rig_.on() ? 230 : 120) : sp.habit == Habit::Bottom ? 260 : rig_.fly() ? 470 : 640;
      auto shy = [&](double x, double y, double radius) {
        const double dx = f.pos.x - x, dy = f.pos.y - y;
        const double d = std::max(1.0, std::hypot(dx, dy));
        if (d >= radius) return;
        const double near = std::sqrt(1.0 - d / radius);
        D = D * (1.0 - 0.6 * near);
        D += Vec3{dx / d, dy / d * 0.8, 0} * (5.0 * near);
        hunting_[i] = std::max(hunting_[i] * (1.0 - near), near);  // hurry, but forget the food
      };
      shy(k.pos.x, k.pos.y, fear);
      if (rig_.bait) shy(rig_.x, rig_.y, fear * 0.62);
    }
    steer_[i] = D;
  }

  // Rivers: where exactly a fish wants to be right now, and how firmly it holds there.
  void station(Fish& f, const Species& sp, Vec3& toGoal) {
    f.hold = 0;
    if (sp.habit != Habit::Stream && sp.habit != Habit::Bottom && !groups_[static_cast<size_t>(f.group)].resting) return;
    if (sp.habit == Habit::Bottom) {  // belly on the pebbles
      const bool tall = kScreens[static_cast<size_t>(screenAt(f.pos.x))].portrait;
      toGoal.y = std::min(sandY(f.pos.z, tall), band(f.pos.x).second + 6) - f.size * 0.17 - f.pos.y;
    }
    f.hold = smooth(430, 150, std::hypot(toGoal.x, toGoal.y));
    // The slack water is never quite still: the fish keeps trimming its place.
    const double own = f.id * 2.399;
    toGoal.x += 15 * std::sin(t_ * 0.53 + own) + 6 * std::sin(t_ * 1.37 + own * 1.7);
    toGoal.y += sp.habit == Habit::Bottom ? 0 : 9 * std::sin(t_ * 0.41 + own * 2.3) + 3 * std::sin(t_ * 1.13 + own);
    if (f.dart > 0) {
      f.dart -= kStep;
      toGoal += f.dartTo;
    } else if (f.hold > 0.8 && sp.dart > 0 && uni(0, 1) < sp.dart * kStep) {
      f.dart = uni(0.5, 1.0);
      f.dartTo = {upstream() * uni(70, 170), -uni(30, 150), 0};
    }
  }

  void hunt(size_t i, Vec3& D) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    f.satiety = std::max(0.0, f.satiety - kStep * 0.11);
    f.chew = std::max(0.0, f.chew - kStep);
    if (pellets_.empty() || f.satiety > 4.0) return;
    const Vec3 h = heading(f);
    const Vec3 mouth{f.pos.x + h.x * f.size * 0.40, f.pos.y + h.y * f.size * 0.40, f.pos.z};
    size_t best = pellets_.size();
    double bestScore = sp.appetite > 1.1 ? 1900 : 1100;  // gure smell chum from the next monitor
    for (size_t k = 0; k < pellets_.size(); ++k) {
      const auto& p = pellets_[k];
      const double dx = p.x - mouth.x, dy = p.y - mouth.y;
      const double d = std::hypot(dx, dy);
      if (f.chew <= 0 && d < 9 + f.size * 0.13) {  // gulp
        f.chew = uni(0.5, 1.1);
        if (p.floats && t_ - lastRise_ > 0.45) {  // a sip leaves a ring on the surface
          lastRise_ = t_;
          moment(Moment::Kind::Ripple, p.x, p.y);
        }
        pellets_.erase(pellets_.begin() + static_cast<std::ptrdiff_t>(k));
        f.satiety += f.size > 160 ? 0.35 : 1.0;
        f.speed = std::min(f.speed * 1.12, f.cruise * sp.sprint);
        return;
      }
      // Different fish favour different pellets, so the group fans out instead of stacking up.
      const double taste = 1.0 + 0.35 * std::fmod(static_cast<double>(f.id * 37 + p.id * 17), 11.0) / 11.0;
      const double score = d * taste;
      if (score < bestScore) { bestScore = score; best = k; }
    }
    if (best == pellets_.size()) return;
    const auto& p = pellets_[best];
    f.hold = 0;  // worth leaving the lie for
    const double hunger = sp.appetite * (1.0 - f.satiety / 5.0);
    // Aim slightly below: the pellet keeps sinking while the fish closes in.
    const double dx = p.x + p.vx * 0.25 - f.pos.x, dy = p.y + (p.rest > 0 ? 0 : p.vy * 0.25) - f.pos.y;
    const double d = std::hypot(dx, dy);
    const double pull = hunger * lerp(3.4, 1.5, smooth(200, 1100, d));
    D = D * (1.0 - 0.6 * hunger);
    D += Vec3{dx / (d + 1), dy / (d + 1), clampd((p.z - f.pos.z) * 2.0, -0.35, 0.35)} * pull;
    hunting_[i] = hunger * lerp(1.0, 0.55, smooth(300, 1100, d));
  }

  void swim(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const Vec3 D = steer_[i];
    const double hunt = hunting_[i];

    // --- heading: rate- and inertia-limited, so reversing is always a 3D U-turn ---
    const double flat = std::hypot(D.x, D.z);
    const double want = flat > 1e-6 ? std::atan2(D.z, D.x) : f.yaw;
    const double diff = wrapPi(want - f.yaw);
    const double maxTurn = sp.turnMax * (1.0 + 0.55 * hunt) * f.agility;
    if (std::abs(diff) > 2.0 && f.turnLatch == 0) {
      // Swing toward whichever side has open water; schools share one side.
      const double mid = 0.5 * (sp.zLo + sp.zHi);
      int side = f.pos.z > mid + 0.06 ? -1 : f.pos.z < mid - 0.06 ? 1 : groups_[static_cast<size_t>(f.group)].turnBias;
      if (sp.count > 8) side = groups_[static_cast<size_t>(f.group)].turnBias;
      if (sp.mode == kRajiform) side = 1;  // mantas bank toward the glass and show their spread wings
      f.turnLatch = std::cos(f.yaw) >= 0 ? side : -side;
    }
    if (std::abs(diff) < 1.5) f.turnLatch = 0;
    double rate = f.turnLatch ? f.turnLatch * maxTurn : clampd(diff * 2.3, -maxTurn, maxTurn);
    f.yawRate += (rate - f.yawRate) * ease(kStep, sp.turnTau);
    f.yaw = wrapPi(f.yaw + f.yawRate * kStep);

    const double pMax = sp.pitchMax * (f.agility > 1 ? 1.7 : 1.0 + 0.45 * hunt);
    const double wantPitch = clampd(std::atan2(-D.y, flat + 0.35), -pMax, pMax);
    f.pitch += (wantPitch - f.pitch) * ease(kStep, 0.22 + sp.turnTau * 0.8);

    // --- propulsion: burst-and-coast against quadratic drag ---
    const double turning = std::abs(f.yawRate) / sp.turnMax;
    double vWant = f.cruise * lerp(1.0, sp.sprint, clampd(hunt, 0, 1)) * (1.0 - 0.26 * std::min(1.0, turning));
    if (hunt > 0.5) vWant *= lerp(0.55, 1.0, clampd(std::cos(diff) * 0.5 + 0.5, 0, 1));
    if (sp.habit == Habit::Lair || sp.habit == Habit::Bottom) vWant *= lerp(0.30, 1.0, smooth(50, 420, f.goalDist));  // hover
    if (sp.mode == kCephalopod) vWant *= 0.62 + 0.95 * std::pow(std::max(0.0, std::sin(f.phase)), 2.0);               // jet, glide
    // River: whoever heads upstream swims that much harder, whoever holds just matches the water.
    const double flow = sp.habit == Habit::Bottom ? 0.0 : flowAt(f.pos.x, f.pos.y);
    if (flow != 0) vWant += std::abs(flow) * std::max(0.0, std::cos(f.yaw) * upstream());
    const bool holding = f.hold > 0.35 && f.urge <= 0;
    if (holding) {
      const double trim = clampd(f.ahead * (f.dart > 0 ? 1.1 : 0.30), -24, f.dart > 0 ? 130 : 42);
      const double match = std::max(5.0, std::abs(flow) + trim) * lerp(0.45, 1.0, clampd(std::cos(f.yaw) * upstream(), 0, 1));
      vWant = lerp(vWant, match, smooth(0.35, 0.75, f.hold));
    }
    const double bandHi = 1.0 + 0.16 * sp.burst, bandLo = 1.0 - 0.24 * sp.burst;
    if (f.bursting && f.speed > vWant * bandHi) f.bursting = false;
    if (!f.bursting && f.speed < vWant * bandLo) f.bursting = true;
    if (sp.burst <= 0) f.bursting = true;
    const double drag = 0.42 / f.cruise;  // 1/units
    if (f.urge > 0) {
      f.speed += (f.urge - f.speed) * ease(kStep, 0.45);
      f.bursting = true;
    } else if (holding) {
      f.speed += (vWant - f.speed) * ease(kStep, f.dart > 0 ? 0.16 : 0.40);
      f.bursting = true;
    } else if (f.bursting) {
      const double top = vWant * (sp.burst > 0 ? 1.0 + 0.30 * sp.burst : 1.0);
      f.speed += (top - f.speed) * (1.1 + 1.6 * hunt + 0.6 * sp.burst) * kStep;
    } else {
      f.speed -= drag * f.speed * f.speed * kStep;
    }
    const double effortWant = f.bursting ? lerp(1.0, clampd(f.speed / f.cruise, 0.7, 2.4), 0.55) + 0.25 * turning
                                         : 0.16 + 0.35 * turning;
    f.effort += (effortWant - f.effort) * ease(kStep, 0.20);
    // Strouhal-style coupling: beat frequency follows speed / (stride * length).
    double beatHz = std::min(5.0, f.speed / (sp.stride * f.size) * clampd(f.effort, 0.1, 1.5));
    if (sp.mode == kCephalopod) beatHz = 0.80 + 0.6 * hunt;             // jets at its own rhythm, not per stride
    if (sp.habit == Habit::Bottom) beatHz = std::max(beatHz, 0.85);    // fins never rest while hovering
    if (sp.habit == Habit::Lair) beatHz = std::max(beatHz, 0.24);
    beatHz = std::max(beatHz, sp.idleBeat * (1.0 + 0.18 * std::sin(t_ * 0.8 + f.id)));  // never still in the current
    f.phase = std::fmod(f.phase + kTau * beatHz * kStep, kTau);

    // The body lies along the path already swum: curvature = turn rate * length / speed.
    const double arc = f.yawRate * f.size / std::max(f.speed, 0.4 * f.cruise);
    const double bendWant = clampd(arc / 1.5, -1.0, 1.0);
    f.bend += (bendWant - f.bend) * ease(kStep, 0.14);

    // --- integrate ---
    const Vec3 h = heading(f);
    const Vec3 water = current_.at(f.pos.x, f.pos.y, t_) * (river() ? 0.6 : 1.0);
    const double drift = clampd(90.0 / f.size, 0.35, 1.0) * (sp.habit == Habit::Bottom ? 0.12 : 0.55);
    f.vel = {h.x * f.speed + water.x * drift + flow, h.y * f.speed + water.y * drift, h.z * f.speed};
    const auto [lo, hi] = band(f.pos.x);
    const double half = f.size * sp.height * 0.5;
    // Soft walls: only the part of the motion that leads further out is damped.
    if (f.pos.y < lo + half * 0.3 && f.vel.y < 60) f.vel.y += (lo + half * 0.3 - f.pos.y) * 1.2;
    if (f.pos.y > hi - half * 0.2 && f.vel.y > -60) f.vel.y -= (f.pos.y - hi + half * 0.2) * 1.2;
    f.vel.y = clampd(f.vel.y, -220, 220);
    f.pos.x += f.vel.x * kStep;
    f.pos.y += f.vel.y * kStep;
    f.pos.x = clampd(f.pos.x, -f.size * 0.75, kWorldW + f.size * 0.75);
    const double nz = f.pos.z + f.vel.z / kDepthUnits * kStep;
    f.pos.z = clampd(nz, std::min(f.pos.z, 0.45), std::max(f.pos.z, 1.05));
  }

  std::mt19937 rng_;
  std::normal_distribution<double> normal_{0.0, 1.0};
  CurrentField current_;
  Order order_ = kPresets[0];
  std::array<double, 3> screenX_{};
  const Habitat* habitat_ = &kHabitats[0];
  std::string_view lighting_ = kLightings[0];
  std::string_view sound_ = kHabitats[0].sound;
  Rig rig_;
  double rigTimer_ = 1e9;    // seconds until the angler's next cast
  std::vector<Moment> moments_;
  double t_ = 0;
  double lastRise_ = -10;
  double flow_ = 0;          // signed river current, + to the right
  std::vector<Fish> fish_;
  std::vector<Group> groups_;
  std::deque<Pellet> pellets_;
  int nextPellet_ = 1;
  int nextFish_ = 1;         // never reused, so viewers cannot blend two different animals
  std::vector<Vec3> steer_;
  std::vector<double> hunting_;
  std::vector<Acc> flockAcc_;
};

// ---------------------------------------------------------------------------------------------
// Minimal JSON reader for action requests
// ---------------------------------------------------------------------------------------------
struct Json {
  enum class T { Null, Bool, Num, Str, Arr, Obj } type = T::Null;
  double num = 0;
  std::string str;
  std::vector<Json> arr;
  std::vector<std::pair<std::string, Json>> obj;

  const Json* get(std::string_view k) const {
    for (const auto& [key, v] : obj) if (key == k) return &v;
    return nullptr;
  }
  std::string_view text(std::string_view k) const {
    const Json* v = get(k);
    return v && v->type == T::Str ? std::string_view(v->str) : std::string_view();
  }
  double number(std::string_view k, double fallback) const {
    const Json* v = get(k);
    return v && v->type == T::Num && std::isfinite(v->num) ? v->num : fallback;
  }
};

class JsonReader {
 public:
  static std::optional<Json> parse(std::string_view s) {
    JsonReader r(s);
    Json v;
    if (!r.value(v, 0)) return std::nullopt;
    r.ws();
    if (r.i_ != s.size()) return std::nullopt;
    return v;
  }

 private:
  explicit JsonReader(std::string_view s) : s_(s) {}
  void ws() { while (i_ < s_.size() && std::strchr(" \t\r\n", s_[i_]) && s_[i_]) ++i_; }
  bool eat(char c) { ws(); if (i_ < s_.size() && s_[i_] == c) { ++i_; return true; } return false; }
  bool word(std::string_view w) { if (s_.substr(i_, w.size()) != w) return false; i_ += w.size(); return true; }

  bool value(Json& out, int depth) {
    if (depth > 8) return false;
    ws();
    if (i_ >= s_.size()) return false;
    const char c = s_[i_];
    if (c == '"') { out.type = Json::T::Str; return string(out.str); }
    if (c == '{') {
      ++i_; out.type = Json::T::Obj;
      if (eat('}')) return true;
      do {
        ws();
        std::string k;
        Json v;
        if (!string(k) || !eat(':') || !value(v, depth + 1)) return false;
        out.obj.emplace_back(std::move(k), std::move(v));
      } while (eat(','));
      return eat('}');
    }
    if (c == '[') {
      ++i_; out.type = Json::T::Arr;
      if (eat(']')) return true;
      do {
        Json v;
        if (!value(v, depth + 1)) return false;
        out.arr.push_back(std::move(v));
      } while (eat(','));
      return eat(']');
    }
    if (word("true")) { out.type = Json::T::Bool; out.num = 1; return true; }
    if (word("false")) { out.type = Json::T::Bool; return true; }
    if (word("null")) return true;
    size_t e = i_;
    while (e < s_.size() && s_[e] && std::strchr("+-.eE0123456789", s_[e])) ++e;
    if (e == i_) return false;
    const std::string token(s_.substr(i_, e - i_));
    char* end = nullptr;
    out.num = std::strtod(token.c_str(), &end);
    if (end != token.c_str() + token.size()) return false;
    i_ = e;
    out.type = Json::T::Num;
    return true;
  }
  bool string(std::string& out) {
    if (i_ >= s_.size() || s_[i_] != '"') return false;
    for (++i_; i_ < s_.size(); ++i_) {
      const char c = s_[i_];
      if (c == '"') { ++i_; return true; }
      if (c != '\\') { out += c; continue; }
      if (++i_ >= s_.size()) return false;
      switch (s_[i_]) {
        case 'n': out += '\n'; break;
        case 't': out += '\t'; break;
        case 'r': out += '\r'; break;
        case 'b': case 'f': break;
        case 'u': i_ += 4; out += '?'; break;  // no action field needs non-ASCII escapes
        default: out += s_[i_];
      }
    }
    return false;
  }
  std::string_view s_;
  size_t i_ = 0;
};

// ---------------------------------------------------------------------------------------------
// Simulation <-> network hand-off
// ---------------------------------------------------------------------------------------------
using Payload = std::shared_ptr<const std::string>;
struct Event { Payload data; bool droppable; };

struct Hub {
  std::mutex mtx;            // guards world and outbox together, keeping meta/frame order exact
  World world;
  std::vector<Event> outbox;
  std::atomic<int> viewers{0};
  int wakeFd = -1;

  explicit Hub(uint32_t seed) : world(seed) {}
  void wake() const {
    const char b = 1;
    [[maybe_unused]] const ssize_t n = ::write(wakeFd, &b, 1);
  }
};

std::atomic<bool> gStop{false};

Payload sse(std::string_view event, std::string_view data) {
  auto s = std::make_shared<std::string>();
  s->reserve(event.size() + data.size() + 24);
  *s += "event: "; *s += event; *s += "\ndata: "; *s += data; *s += "\n\n";
  return s;
}

std::string momentJson(const Moment& m, std::string_view kind) {
  std::string o = "{";
  if (!kind.empty()) { o += "\"kind\":\""; o += kind; o += "\","; }
  if (m.kind == Moment::Kind::FlyTake) { o += "\"big\":"; o += m.big ? "true" : "false"; o += ','; }
  o += "\"wx\":"; putNum(o, m.x, 1);
  o += ",\"wy\":"; putNum(o, m.y, 1);
  o += ",\"t\":"; putNum(o, m.t, 3);
  o += '}';
  return o;
}

// Queues ripples and fishing moments. The caller holds hub.mtx.
bool publishMoments(Hub& hub) {
  const auto moments = hub.world.takeMoments();
  if (moments.empty() || hub.viewers.load(std::memory_order_relaxed) == 0) return false;
  for (const auto& m : moments) {
    switch (m.kind) {
      case Moment::Kind::Ripple: hub.outbox.push_back({sse("ripple", momentJson(m, "")), false}); break;
      case Moment::Kind::Splash: hub.outbox.push_back({sse("fishing", momentJson(m, "splash")), false}); break;
      case Moment::Kind::Strike: hub.outbox.push_back({sse("fishing", momentJson(m, "strike")), false}); break;
      case Moment::Kind::Struggle: hub.outbox.push_back({sse("fishing", momentJson(m, "struggle")), false}); break;
      case Moment::Kind::FlyCast: hub.outbox.push_back({sse("fishing", momentJson(m, "fly_cast")), false}); break;
      case Moment::Kind::FlyTake: hub.outbox.push_back({sse("fishing", momentJson(m, "fly_take")), false}); break;
    }
  }
  return true;
}

void simulate(Hub& hub) {
  auto next = Clock::now();
  uint64_t tick = 0;
  const auto step = std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(kStep));
  while (!gStop.load(std::memory_order_relaxed)) {
    next += step;
    std::this_thread::sleep_until(next);
    // After sleep/suspend, resume from now instead of fast-forwarding.
    if (Clock::now() - next > std::chrono::milliseconds(250)) next = Clock::now();
    bool notify = false;
    {
      std::lock_guard lock(hub.mtx);
      hub.world.step();
      notify = publishMoments(hub);
      if (++tick % 2 == 0 && hub.viewers.load(std::memory_order_relaxed) > 0) {
        hub.outbox.push_back({sse("frame", hub.world.frameJson()), true});
        notify = true;
      }
    }
    if (notify) hub.wake();
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP + SSE server
// ---------------------------------------------------------------------------------------------
class Server {
 public:
  Server(Hub& hub, fs::path root, int listenFd, int wakeRead)
      : hub_(hub), root_(std::move(root)), listen_(listenFd), wakeRead_(wakeRead) {}

  void run() {
    std::vector<pollfd> fds;
    while (!gStop.load(std::memory_order_relaxed)) {
      fds.clear();
      fds.push_back({wakeRead_, POLLIN, 0});
      fds.push_back({listen_, POLLIN, 0});
      for (const auto& c : conns_) {
        const short want = static_cast<short>((c->closing ? 0 : POLLIN) | (c->queue.empty() ? 0 : POLLOUT));
        fds.push_back({c->fd, want, 0});
      }
      if (::poll(fds.data(), static_cast<nfds_t>(fds.size()), 1000) < 0 && errno != EINTR) break;

      const auto now = Clock::now();
      const size_t polled = conns_.size();
      if (fds[0].revents) { char sink[256]; while (::read(wakeRead_, sink, sizeof sink) > 0) {} }
      for (size_t i = 0; i < polled; ++i) {
        Conn& c = *conns_[i];
        const short ev = fds[i + 2].revents;
        if (ev & (POLLERR | POLLNVAL)) { c.dead = true; continue; }
        if (ev & (POLLIN | POLLHUP)) receive(c, now);
      }
      broadcast();
      for (auto& c : conns_) {
        if (!c->dead && !c->queue.empty()) flush(*c, now);
        expire(*c, now);
      }
      std::erase_if(conns_, [&](const std::unique_ptr<Conn>& c) {
        if (!c->dead) return false;
        if (c->stream) hub_.viewers.fetch_sub(1);
        ::close(c->fd);
        return true;
      });
      if (fds[1].revents & POLLIN) acceptAll(now);
    }
    for (auto& c : conns_) ::close(c->fd);
    conns_.clear();
  }

 private:
  struct Conn {
    int fd = -1;
    std::string in;
    std::deque<Event> queue;
    size_t sent = 0;       // bytes of queue.front() already written
    bool stream = false;   // SSE subscriber
    bool closing = false;  // close once the queue drains
    bool dead = false;
    Clock::time_point progress;
  };
  static constexpr size_t kMaxHeader = 16 * 1024, kMaxBody = 64 * 1024, kMaxConns = 128;

  void acceptAll(Clock::time_point now) {
    for (;;) {
      const int fd = ::accept(listen_, nullptr, nullptr);
      if (fd < 0) return;
      if (conns_.size() >= kMaxConns) { ::close(fd); continue; }
      ::fcntl(fd, F_SETFL, O_NONBLOCK);
      ::fcntl(fd, F_SETFD, FD_CLOEXEC);
      const int on = 1;
      ::setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
      ::setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &on, sizeof on);
      ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
      auto c = std::make_unique<Conn>();
      c->fd = fd;
      c->progress = now;
      conns_.push_back(std::move(c));
    }
  }

  void receive(Conn& c, Clock::time_point now) {
    char buf[8192];
    for (;;) {
      const ssize_t n = ::recv(c.fd, buf, sizeof buf, 0);
      if (n > 0) {
        if (c.stream || c.closing) continue;  // nothing further is expected from the peer
        c.in.append(buf, static_cast<size_t>(n));
        c.progress = now;
        if (c.in.size() > kMaxHeader + kMaxBody) { c.dead = true; return; }
        continue;
      }
      if (n < 0 && errno == EINTR) continue;
      if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
      // EOF or error. A half-closed client may still be waiting for a queued response.
      if (n < 0 || c.stream || (!c.closing && c.in.empty())) { c.dead = true; return; }
      if (c.closing) return;
      parse(c);
      if (!c.closing) c.dead = true;
      return;
    }
    if (!c.stream && !c.closing) parse(c);
  }

  void parse(Conn& c) {
    const size_t end = c.in.find("\r\n\r\n");
    if (end == std::string::npos) {
      if (c.in.size() > kMaxHeader) respond(c, "431 Request Header Fields Too Large", "text/plain", "too large");
      return;
    }
    const std::string_view head(c.in.data(), end);
    const size_t eol = std::min(head.find("\r\n"), head.size());
    const std::string_view line = head.substr(0, eol);
    const size_t a = line.find(' ');
    const size_t b = a == std::string_view::npos ? a : line.find(' ', a + 1);
    if (b == std::string_view::npos) return respond(c, "400 Bad Request", "text/plain", "bad request");
    const std::string method(line.substr(0, a));
    std::string target(line.substr(a + 1, b - a - 1));

    size_t length = 0;
    for (size_t p = eol; p < head.size();) {
      p += 2;
      const size_t e = std::min(head.find("\r\n", p), head.size());
      const std::string_view h = head.substr(p, e - p);
      constexpr std::string_view key = "content-length:";
      if (h.size() > key.size() &&
          std::equal(key.begin(), key.end(), h.begin(), [](char x, char y) { return x == std::tolower(static_cast<unsigned char>(y)); })) {
        std::string_view v = h.substr(key.size());
        while (!v.empty() && v.front() == ' ') v.remove_prefix(1);
        const auto r = std::from_chars(v.data(), v.data() + v.size(), length);
        if (r.ec != std::errc() || length > kMaxBody) return respond(c, "413 Content Too Large", "text/plain", "too large");
      }
      p = e;
    }
    if (c.in.size() < end + 4 + length) return;
    const std::string body = c.in.substr(end + 4, length);
    c.in.clear();
    if (const size_t q = target.find('?'); q != std::string::npos) target.resize(q);
    route(c, method, target, body);
  }

  void route(Conn& c, const std::string& method, const std::string& path, const std::string& body) {
    const bool get = method == "GET" || method == "HEAD";
    if (method == "OPTIONS") return respond(c, "204 No Content", "text/plain", "");
    if (path == "/events" && method == "GET") return subscribe(c);
    if (path == "/api/meta" && get) {
      std::string json;
      { std::lock_guard lock(hub_.mtx); json = hub_.world.metaJson(); }
      return respond(c, "200 OK", "application/json; charset=utf-8", std::move(json), method == "HEAD");
    }
    if (path == "/api/action") {
      if (method != "POST") return respond(c, "405 Method Not Allowed", "text/plain", "POST only");
      return action(c, body);
    }
    if (!get) return respond(c, "405 Method Not Allowed", "text/plain", "method not allowed");
    serveFile(c, path, method == "HEAD");
  }

  void subscribe(Conn& c) {
    static const Payload head = std::make_shared<const std::string>(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache, no-transform\r\n"
        "Connection: keep-alive\r\nX-Accel-Buffering: no\r\nAccess-Control-Allow-Origin: *\r\n\r\nretry: 1000\n\n");
    std::vector<Event> pending;
    std::string meta;
    {
      std::lock_guard lock(hub_.mtx);
      pending.swap(hub_.outbox);  // older events belong to earlier subscribers only
      meta = hub_.world.metaJson();
      hub_.viewers.fetch_add(1);
    }
    deliver(pending);
    c.stream = true;
    c.queue.push_back({head, false});
    c.queue.push_back({sse("meta", meta), false});
  }

  void action(Conn& c, const std::string& body) {
    const auto req = JsonReader::parse(body);
    if (!req || req->type != Json::T::Obj)
      return respond(c, "400 Bad Request", "application/json", R"({"ok":false,"error":"invalid JSON"})");
    const std::string_view act = req->text("action");
    std::string error, reply;
    std::string_view status = "400 Bad Request";
    {
      std::lock_guard lock(hub_.mtx);
      World& w = hub_.world;
      bool changed = false;
      if (act == "feed") {
        const double wx = clampd(req->number("wx", kWorldW / 2), 0, kWorldW);
        const double wy = clampd(req->number("wy", 700), 0, kWorldH);
        w.feed(wx, wy);
        std::string r = "{\"t\":";
        putNum(r, w.time(), 3);
        r += ",\"wx\":"; putNum(r, wx, 1);
        r += ",\"wy\":"; putNum(r, wy, 1);
        r += '}';
        hub_.outbox.push_back({sse("ripple", r), false});
      } else if (act == "lighting") {
        if (w.setLighting(req->text("lighting"))) changed = true;
        else error = "unknown lighting";
      } else if (act == "habitat") {
        if (w.setHabitat(req->text("habitat"))) changed = true;
        else error = "unknown habitat";
      } else if (act == "sound") {
        if (w.setSound(req->text("sound"))) changed = true;
        else error = "unknown sound";
      } else if (act == "cast_fly" || act == "drop_squid") {  // two names for one rod
        if (w.cast()) publishMoments(hub_);
        else {
          status = "409 Conflict";
          error = w.hasAngler() ? "a rig is already in the water" : "nobody fishes in this habitat";
        }
      } else if (act == "cycle_order") {
        w.cycleOrder();
        changed = true;
      } else if (act == "order") {
        if (const auto o = readOrder(req->get("order"))) { w.setOrder(*o); changed = true; }
        else error = "order must list spock, scotty and picard once each";
      } else {
        error = "unknown action";
      }
      if (changed) hub_.outbox.push_back({sse("meta", w.metaJson()), false});
      if (error.empty()) {
        reply = "{\"ok\":true,\"order\":";
        World::putOrder(reply, w.order());
        reply += ",\"lighting\":\"";
        reply += w.lighting();
        reply += "\",\"habitat\":\"";
        reply += w.habitat();
        reply += "\",\"sound\":\"";
        reply += w.sound();
        reply += "\",\"rig\":\"";
        reply += w.rigState();
        reply += "\"}";
      }
    }
    if (!error.empty())
      return respond(c, status, "application/json", "{\"ok\":false,\"error\":\"" + error + "\"}");
    respond(c, "200 OK", "application/json", std::move(reply));
  }

  static std::optional<Order> readOrder(const Json* v) {
    if (!v || v->arr.size() != 3) return std::nullopt;
    Order o{-1, -1, -1};
    for (size_t i = 0; i < 3; ++i)
      for (size_t s = 0; s < 3; ++s)
        if (v->arr[i].str == kScreens[s].name) o[i] = static_cast<int>(s);
    Order sorted = o;
    std::sort(sorted.begin(), sorted.end());
    if (sorted != Order{0, 1, 2}) return std::nullopt;
    return o;
  }

  void serveFile(Conn& c, const std::string& raw, bool headOnly) {
    std::string rel;
    for (size_t i = 0; i < raw.size(); ++i) {
      if (raw[i] == '%' && i + 2 < raw.size()) {
        unsigned v = 0;
        const auto r = std::from_chars(&raw[i + 1], &raw[i + 1] + 2, v, 16);
        if (r.ptr != &raw[i + 1] + 2 || v == 0) return respond(c, "400 Bad Request", "text/plain", "bad path");
        rel += static_cast<char>(v);
        i += 2;
      } else {
        rel += raw[i];
      }
    }
    while (!rel.empty() && rel.front() == '/') rel.erase(0, 1);
    if (rel.empty()) rel = "index.html";
    std::error_code ec;
    const fs::path file = fs::weakly_canonical(root_ / rel, ec);
    const auto [rootEnd, _] = std::mismatch(root_.begin(), root_.end(), file.begin(), file.end());
    if (ec || rootEnd != root_.end() || !fs::is_regular_file(file, ec))
      return respond(c, "404 Not Found", "text/plain", "Not Found", headOnly);
    std::ifstream in(file, std::ios::binary);
    std::string data((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    respond(c, "200 OK", mime(file.extension().string()), std::move(data), headOnly);
  }

  static std::string_view mime(std::string ext) {
    for (char& ch : ext) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    static const std::map<std::string, std::string_view> types{
        {".html", "text/html; charset=utf-8"}, {".css", "text/css; charset=utf-8"},
        {".js", "text/javascript; charset=utf-8"}, {".json", "application/json; charset=utf-8"},
        {".png", "image/png"}, {".webp", "image/webp"}, {".jpg", "image/jpeg"}, {".jpeg", "image/jpeg"},
        {".svg", "image/svg+xml"}, {".ico", "image/x-icon"}, {".woff2", "font/woff2"}};
    const auto it = types.find(ext);
    return it == types.end() ? std::string_view("application/octet-stream") : it->second;
  }

  void respond(Conn& c, std::string_view status, std::string_view type, std::string body, bool headOnly = false) {
    auto out = std::make_shared<std::string>();
    out->reserve(body.size() + 320);
    *out += "HTTP/1.1 "; *out += status;
    *out += "\r\nContent-Type: "; *out += type;
    *out += "\r\nContent-Length: " + std::to_string(body.size());
    *out += "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nAccess-Control-Allow-Origin: *"
            "\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n";
    if (!headOnly) *out += body;
    c.queue.push_back({std::move(out), false});
    c.closing = true;
  }

  void broadcast() {
    std::vector<Event> pending;
    { std::lock_guard lock(hub_.mtx); pending.swap(hub_.outbox); }
    deliver(pending);
  }

  void deliver(const std::vector<Event>& events) {
    for (const auto& e : events) {
      for (auto& c : conns_) {
        if (!c->stream || c->dead) continue;
        if (e.droppable && c->queue.size() > 6) {
          // Behind: forget stale frames, but never one that is already partly on the wire.
          const auto from = c->queue.begin() + (c->sent > 0 ? 1 : 0);
          c->queue.erase(std::remove_if(from, c->queue.end(), [](const Event& q) { return q.droppable; }), c->queue.end());
        }
        c->queue.push_back(e);
      }
    }
  }

  static void flush(Conn& c, Clock::time_point now) {
    while (!c.queue.empty()) {
      const std::string& d = *c.queue.front().data;
      const ssize_t n = ::send(c.fd, d.data() + c.sent, d.size() - c.sent, 0);
      if (n < 0) {
        if (errno == EINTR) continue;
        if (errno != EAGAIN && errno != EWOULDBLOCK) c.dead = true;
        return;
      }
      c.progress = now;
      c.sent += static_cast<size_t>(n);
      if (c.sent < d.size()) continue;
      c.queue.pop_front();
      c.sent = 0;
    }
    if (c.closing) { ::shutdown(c.fd, SHUT_WR); c.dead = true; }
  }

  static void expire(Conn& c, Clock::time_point now) {
    const auto idle = now - c.progress;
    const bool stuck = !c.queue.empty() && idle > std::chrono::seconds(10);
    const bool silent = !c.stream && c.queue.empty() && idle > std::chrono::seconds(10);
    if (stuck || silent) c.dead = true;
  }

  Hub& hub_;
  fs::path root_;
  int listen_;
  int wakeRead_;
  std::vector<std::unique_ptr<Conn>> conns_;
};

int openListener(uint16_t port) {
  const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  const int on = 1;
  ::setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_ANY);
  addr.sin_port = htons(port);
  if (::bind(fd, reinterpret_cast<const sockaddr*>(&addr), sizeof addr) < 0 || ::listen(fd, 64) < 0) {
    const int saved = errno;
    ::close(fd);
    errno = saved;
    return -1;
  }
  ::fcntl(fd, F_SETFL, O_NONBLOCK);
  ::fcntl(fd, F_SETFD, FD_CLOEXEC);
  return fd;
}

template <class T>
T envNumber(const char* name, T fallback) {
  const char* v = std::getenv(name);
  if (!v || !*v) return fallback;
  T out{};
  const auto r = std::from_chars(v, v + std::strlen(v), out);
  if (r.ec != std::errc() || *r.ptr != '\0') {
    std::fprintf(stderr, "invalid %s: %s\n", name, v);
    std::exit(2);
  }
  return out;
}

}  // namespace

int main(int, char** argv) {
  std::signal(SIGPIPE, SIG_IGN);
  std::signal(SIGINT, [](int) { gStop.store(true); });
  std::signal(SIGTERM, [](int) { gStop.store(true); });

  const auto port = envNumber<uint16_t>("AQUARIUM_PORT", 18880);
  const auto seed = envNumber<uint32_t>("AQUARIUM_SEED", std::random_device{}());

  std::error_code ec;
  const char* dir = std::getenv("AQUARIUM_WEB_DIR");
  fs::path root = dir && *dir ? fs::path(dir) : fs::path("web");
  if (!(dir && *dir) && !fs::is_directory(root, ec)) root = fs::path(argv[0]).parent_path() / "web";
  root = fs::canonical(root, ec);
  if (ec) {
    std::fprintf(stderr, "web directory not found (set AQUARIUM_WEB_DIR)\n");
    return 1;
  }

  const int listener = openListener(port);
  if (listener < 0) {
    std::fprintf(stderr, "cannot listen on port %u: %s\n", static_cast<unsigned>(port), std::strerror(errno));
    return 1;
  }
  int wake[2];
  if (::pipe(wake) != 0) { std::perror("pipe"); return 1; }
  for (int fd : wake) { ::fcntl(fd, F_SETFL, O_NONBLOCK); ::fcntl(fd, F_SETFD, FD_CLOEXEC); }

  Hub hub(seed);
  hub.wakeFd = wake[1];
  std::printf("Fleet aquarium (C++20, 60 Hz sim / 30 Hz SSE) on http://0.0.0.0:%u - %zu creatures, web: %s\n",
              static_cast<unsigned>(port), hub.world.fishCount(), root.c_str());
  std::fflush(stdout);

  std::thread sim(simulate, std::ref(hub));
  Server(hub, root, listener, wake[0]).run();
  gStop.store(true);
  sim.join();
  ::close(listener);
  ::close(wake[0]);
  ::close(wake[1]);
  return 0;
}
