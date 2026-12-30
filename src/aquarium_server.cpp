// Fleet aquarium: authoritative 3D fish simulation (60 Hz) + HTTP/SSE server (30 Hz).
//
// One process simulates a single 4400 x 1920 underwater world shared by three Macs. Twenty habitats, among them
// "genryu" (a beech-forest headwater stream, the default), "kushiro" (a marshland river),
// "iso" (a Japanese rocky shore), "reef" (a tropical coral reef), "amazon" (a planted tank whose fish
// are raised over days and remembered on disk), "ocean" (a blue whale, whale shark, orcas and dolphins
// in the open sea), "cretaceous" (the Tethys, where a mosasaur ambushes prey at the surface),
// "night" (a bioluminescent nocturnal sea with a swirling sardine bait ball, firefly squid and jellies)
// and "arctic" (sea-ice leads with a paddling polar bear, narwhals, playful seals and an Arctic bait ball). The ten
// full-3D ones are "kelp", "okiai" (an offshore reef for the rod), the two polar seas and six great aquariums.
// An unseen angler now and then drifts a dry fly over the stream, strips a streamer through the river, lowers a
// live squid for the giant grouper (kue) of the rocky shore, or a live horse mackerel over the offshore reef.
// Seven Japanese methods can be chosen with "set_lure"; where the hook takes hold (HookSpot) decides the fight.
// Both rivers flow away from picard and its waterfall. A 240 s tide makes the fish bold or sluggish.
// Threads: a simulation thread (fixed 1/60 s step) and one poll()-driven network thread.
// Every socket is non-blocking, so a slow viewer only loses its own frames.
//
// Build: clang++ -std=c++20 -O3 -Wall -Wextra -pthread src/aquarium_server.cpp -o aquarium_server
// Env:   AQUARIUM_PORT (18880), AQUARIUM_WEB_DIR (./web), AQUARIUM_SEED (random)
//        AQUARIUM_STATE_PATH (./aquarium_raising_state.json)
//
// With -DAQUARIUM_EMBEDDED there is no main(): an app starts and stops the same engine through
// aquarium_start_embedded() / aquarium_stop_embedded(), served to itself on 127.0.0.1 only.
//
// The mermaid ("mermaid", optionally with "enabled") can be called into any habitat or sent away; each habitat
// remembers its own answer until the server stops. She starts out in the reef and in the ocean.
//
// Interactive fishing ("game_mode"): a player takes the rod over from the unseen angler. While it is off,
// nothing of it runs and nothing of it is sent.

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
#include <initializer_list>
#include <iterator>
#include <map>
#include <memory>
#include <mutex>
#include <numbers>
#include <numeric>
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
constexpr double kFar = 0.22, kNear = 1.02;  // how far animals go into the blue, and toward the lens
constexpr double kRigZ = 0.92;          // the angler's line hangs here, on the viewer's side of the rocks
constexpr double kFightZ = 0.84;        // no fish bites or fights farther away than this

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
// Perspective: how large something at depth z is drawn. The renderer uses the same formula.
double depthScale(double z) { return lerp(0.34, 1.28, clampd((z - 0.18) / 0.87, 0.0, 1.0)); }
// The same distance swum covers less of the picture the farther away it happens.
double pace(double z) { return 0.50 + 0.55 * depthScale(z); }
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

// Reef masses traced from the tank backdrops, in screen-local world units. They occupy the depths between
// kReefBack and kReefFront: farther fish pass behind them, where the renderer hides them, nearer ones in front.
struct Reef { int screen; double cx, cy, rx, ry; };
constexpr double kReefBack = 0.62, kReefFront = 0.84;

// Height at which the picture shows the ground at depth 0.3, 0.4 .. 1.0, per screen of kScreens. Measured in the
// depth maps web/assets/depth: whatever swims lower than this at that depth would be inside the sand.
using Ground = std::array<std::array<double, 8>, 3>;
constexpr Ground kGenryuGround{{
    {1265, 1315, 1400, 1455, 1515, 1535, 1535, 1565},
    {1145, 1180, 1230, 1250, 1340, 1380, 1445, 1505},
    {1315, 1395, 1495, 1590, 1695, 1785, 1905, 2025}}};
constexpr Ground kKushiroGround{{
    {1190, 1235, 1310, 1360, 1400, 1455, 1520, 1590},
    {1095, 1145, 1220, 1275, 1320, 1380, 1445, 1510},
    {1230, 1310, 1460, 1545, 1630, 1705, 1830, 1950}}};
constexpr Ground kIsoGround{{
    {1260, 1260, 1400, 1500, 1535, 1535, 1535, 1565},
    {1155, 1155, 1255, 1320, 1350, 1405, 1465, 1530},
    {1345, 1345, 1585, 1705, 1855, 1920, 1920, 1950}}};
constexpr Ground kCoralGround{{
    {1225, 1325, 1370, 1400, 1430, 1470, 1510, 1550},
    {1265, 1340, 1375, 1400, 1425, 1450, 1480, 1515},
    {1440, 1605, 1670, 1745, 1805, 1880, 1920, 1960}}};
constexpr Ground kAmazonGround{{
    {1145, 1150, 1260, 1300, 1350, 1405, 1465, 1530},
    {1220, 1255, 1275, 1335, 1360, 1410, 1460, 1505},
    {1320, 1320, 1320, 1500, 1605, 1745, 1840, 1935}}};
constexpr Ground kCretaceousGround{{
    {1340, 1385, 1475, 1535, 1535, 1535, 1535, 1565},
    {1440, 1490, 1535, 1535, 1535, 1535, 1535, 1565},
    {1920, 1920, 1920, 1920, 1920, 1920, 1920, 1950}}};
constexpr Ground kNightGround{{
    {1506, 1564, 1564, 1564, 1564, 1564, 1564, 1564},
    {1222, 1233, 1287, 1339, 1387, 1435, 1488, 1506},
    {1495, 1633, 1950, 1950, 1950, 1950, 1950, 1950}}};
constexpr Ground kArcticGround{{{1564, 1564, 1564, 1564, 1564, 1564, 1564, 1564},
                                {1269, 1279, 1323, 1363, 1404, 1444, 1488, 1506},
                                {1950, 1950, 1950, 1950, 1950, 1950, 1950, 1950}}};
constexpr Ground kMangroveGround{{
    {1120, 1253, 1259, 1384, 1444, 1517, 1564, 1564},
    {1120, 1120, 1392, 1482, 1482, 1482, 1564, 1564},
    {1280, 1454, 1533, 1565, 1672, 1770, 1876, 1950}}};
constexpr Ground kKelpGround{{
    {1208, 1253, 1286, 1353, 1406, 1428, 1449, 1480},
    {1255, 1250, 1286, 1352, 1400, 1447, 1501, 1556},
    {1291, 1380, 1445, 1491, 1563, 1668, 1780, 1897}}};
constexpr Ground kTrenchGround{{
    {1120, 1120, 1150, 1223, 1376, 1484, 1532, 1564},
    {1120, 1120, 1120, 1125, 1246, 1365, 1482, 1564},
    {1280, 1280, 1778, 1864, 1864, 1864, 1950, 1950}}};
// The full-3D habitats have real sea floors; these heights only have to agree with them roughly.
constexpr Ground kOkiaiGround{{
    {1230, 1262, 1310, 1372, 1420, 1455, 1490, 1520},
    {1240, 1262, 1300, 1360, 1410, 1452, 1496, 1530},
    {1320, 1400, 1480, 1560, 1640, 1730, 1820, 1900}}};
constexpr Ground kAntarcticGround{{
    {1500, 1510, 1520, 1530, 1540, 1548, 1556, 1564},
    {1400, 1420, 1440, 1460, 1480, 1496, 1508, 1520},
    {1760, 1800, 1840, 1870, 1895, 1915, 1935, 1950}}};
constexpr Ground kChuraumiGround{{
    {1360, 1380, 1405, 1430, 1452, 1474, 1496, 1520},
    {1355, 1378, 1402, 1428, 1450, 1472, 1495, 1520},
    {1600, 1650, 1700, 1750, 1795, 1835, 1870, 1905}}};
constexpr Ground kHakkeijimaGround{{
    {1370, 1390, 1412, 1434, 1456, 1478, 1500, 1522},
    {1370, 1390, 1412, 1434, 1456, 1478, 1500, 1522},
    {1610, 1660, 1705, 1750, 1795, 1835, 1875, 1910}}};
constexpr Ground kKasaiGround{{
    {1390, 1408, 1426, 1444, 1462, 1482, 1502, 1524},
    {1390, 1408, 1426, 1444, 1462, 1482, 1502, 1524},
    {1640, 1680, 1720, 1760, 1800, 1840, 1878, 1912}}};
constexpr Ground kKaiyukanGround{{
    {1330, 1356, 1384, 1412, 1438, 1464, 1490, 1518},
    {1330, 1356, 1384, 1412, 1438, 1464, 1490, 1518},
    {1560, 1615, 1670, 1725, 1775, 1822, 1865, 1905}}};
constexpr Ground kGeorgiaGround{{
    {1365, 1386, 1408, 1432, 1454, 1476, 1498, 1521},
    {1360, 1382, 1406, 1430, 1452, 1475, 1498, 1521},
    {1605, 1655, 1702, 1750, 1795, 1836, 1874, 1908}}};
constexpr Ground kAtlantisGround{{
    {1310, 1340, 1372, 1404, 1432, 1460, 1488, 1518},
    {1315, 1344, 1374, 1405, 1433, 1461, 1489, 1518},
    {1520, 1585, 1650, 1712, 1766, 1816, 1862, 1904}}};
constexpr std::array<Reef, 8> kOkiaiRocks{{
    {0, 240, 1290, 330, 230}, {0, 860, 1410, 250, 130}, {0, 1330, 1380, 220, 150},
    {1, 420, 1400, 240, 140}, {1, 900, 1270, 260, 220}, {1, 1310, 1410, 220, 130},
    {2, 980, 1080, 280, 780}, {2, 420, 1660, 260, 190},
}};
constexpr std::array<Reef, 5> kAntarcticIce{{
    {0, 250, 1300, 340, 250}, {0, 1240, 1440, 240, 100}, {1, 480, 1430, 220, 90}, {1, 1260, 1400, 230, 120},
    {2, 960, 1500, 250, 330},
}};
constexpr std::array<Reef, 5> kChuraumiRocks{{
    {0, 260, 1390, 270, 140}, {0, 1280, 1420, 240, 110}, {1, 820, 1420, 260, 110},
    {2, 300, 1700, 240, 160}, {2, 920, 1640, 230, 220},
}};
constexpr std::array<Reef, 4> kHakkeijimaRocks{{
    {0, 380, 1430, 240, 100}, {1, 1140, 1430, 250, 100}, {2, 340, 1730, 220, 130}, {2, 900, 1700, 230, 160},
}};
constexpr std::array<Reef, 3> kKasaiRocks{{{0, 760, 1460, 240, 80}, {1, 820, 1460, 240, 80}, {2, 620, 1770, 250, 110}}};
constexpr std::array<Reef, 7> kKaiyukanRocks{{
    {0, 230, 1330, 270, 190}, {0, 1180, 1410, 230, 120}, {1, 360, 1410, 230, 120}, {1, 1240, 1330, 260, 190},
    {2, 980, 1480, 240, 330}, {2, 360, 1700, 240, 150}, {2, 720, 1760, 170, 100},
}};
constexpr std::array<Reef, 5> kGeorgiaRocks{{
    {0, 420, 1420, 250, 110}, {0, 1340, 1390, 220, 140}, {1, 700, 1420, 270, 110},
    {2, 320, 1710, 240, 150}, {2, 930, 1650, 220, 210},
}};
constexpr std::array<Reef, 8> kAtlantisRuins{{
    {0, 220, 1240, 240, 270}, {0, 780, 1420, 230, 120}, {0, 1330, 1300, 210, 220},
    {1, 340, 1330, 230, 190}, {1, 860, 1420, 240, 120}, {1, 1330, 1280, 210, 240},
    {2, 960, 1380, 230, 420}, {2, 360, 1660, 250, 190},
}};
constexpr std::array<Reef, 7> kCoralReefs{{
    {0, 60, 1130, 400, 370}, {0, 598, 1276, 240, 134},
    {1, 508, 1306, 240, 164}, {1, 836, 1157, 284, 105}, {1, 1120, 1306, 224, 164},
    {2, 1108, 1053, 415, 859}, {2, 526, 1440, 166, 152},
}};
constexpr std::array<Reef, 7> kNightRocks{{
    {0, 220, 1080, 320, 440}, {0, 560, 1360, 260, 180}, {0, 860, 1450, 160, 90},
    {1, 390, 1430, 150, 70}, {1, 1280, 1410, 160, 80},
    {2, 980, 1020, 300, 860}, {2, 640, 1620, 210, 220},
}};
constexpr std::array<Reef, 5> kArcticRocks{{{0, 260, 1180, 380, 360},
                                            {0, 620, 1420, 240, 140},
                                            {1, 380, 1430, 160, 75},
                                            {1, 1220, 1410, 180, 80},
                                            {2, 980, 960, 290, 900}}};
constexpr std::array<Reef, 7> kMangroveRocks{{
    {0, 620, 1080, 320, 440}, {0, 820, 1390, 260, 170},
    {1, 880, 1100, 210, 420}, {1, 890, 1400, 260, 165}, {1, 1380, 1360, 180, 190},
    {2, 540, 1060, 240, 740}, {2, 560, 1640, 320, 210},
}};
constexpr std::array<Reef, 7> kKelpRocks{{
    {0, 680, 1357, 247, 134}, {0, 1200, 1328, 189, 174},
    {1, 450, 1458, 238, 130}, {1, 1140, 1391, 244, 138}, {1, 790, 1122, 456, 309},
    {2, 360, 1653, 252, 156}, {2, 910, 1620, 212, 201},
}};
constexpr std::array<Reef, 7> kTrenchRocks{{
    {0, 420, 1360, 320, 185}, {0, 1040, 1390, 300, 165},
    {1, 480, 1400, 280, 155}, {1, 1120, 1400, 290, 160},
    {2, 980, 960, 260, 880}, {2, 760, 1660, 220, 190}, {0, 280, 1160, 200, 280},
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

// Bogwood and boulders of the planted tank, and where a barramundi waits beside them.
constexpr std::array<Reef, 6> kAmazonWood{{
    {0, 330, 1080, 440, 380}, {0, 900, 1250, 300, 150},
    {1, 330, 1300, 320, 100}, {1, 1270, 1300, 320, 100},
    {2, 1010, 900, 300, 700}, {2, 640, 1500, 290, 170},
}};
constexpr std::array<Lair, 8> kAmazonLairs{{
    {0, 1080, 1320}, {0, 900, 1360},
    {1, 270, 1210}, {1, 800, 1300}, {1, 1290, 1200},
    {2, 430, 1480}, {2, 560, 1330}, {2, 360, 1610},
}};

// Shelf, reef crests and the great cliff of the Cretaceous sea.
constexpr std::array<Reef, 6> kCretaceousRocks{{
    {0, 260, 1290, 540, 270}, {0, 900, 1390, 330, 190},
    {1, 240, 1490, 300, 80}, {1, 1370, 1470, 330, 110},
    {2, 1020, 1000, 420, 560}, {2, 960, 1640, 380, 420},
}};

// ---------------------------------------------------------------------------------------------
// Species
// ---------------------------------------------------------------------------------------------
enum SwimMode { kCarangiform = 0, kRajiform = 1, kChelonian = 2, kReefGlider = 3, kCephalopod = 4, kCetacean = 5,
                kPlesiosaur = 6, kMermaid = 7, kFlatfish = 8, kBenthic = 9, kMedusa = 10,
                kAnguilliform = 11, kQuadruped = 12 };
// Lair: waits in caves. Bottom: hovers over the rocks at the foot of the reef, or rests on sand.
// Stream: holds in a lie with its nose to the current, then moves on to another one.
// Leviathan: too long to turn on one monitor; sweeps through all three and comes about beyond the edge.
// Drifter: hangs in the water and jets along backwards, shell first.
// BaitBall: orbits in a tight 3D toroidal vortex sphere that contracts and splits around predators.
// Crawler: creeps or perches directly along foreground rock, coral and cave ledges.
// Medusa: pulses upward on rhythmic bell contractions and sinks softly with the current.
enum class Habit { Cruiser, Reef, Lair, Bottom, Stream, Leviathan, Drifter, BaitBall, Crawler, Medusa };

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
  bool lane = false;          // never leaves its share of the water column
};

// Builds shared by several habitats; like() sets their number, size and groups for the water at hand.
constexpr Species kBluefin{"bluefin_tuna", "クロマグロ", 1, 200, 240, kCarangiform, Habit::Cruiser, 215, 255, 1.6, 1.05, 0.28, 0.34,
                           0.10, 0.62, 0.30, 0.94, 0.27, 0.62, 0.25, 3.6, 1.15, 1.15, 0.85, 0.55, {1}};
constexpr Species kBuri{"buri", "ブリ", 1, 180, 210, kCarangiform, Habit::Cruiser, 150, 185, 1.7, 1.50, 0.21, 0.36,
                        0.12, 0.64, 0.32, 0.95, 0.27, 0.64, 0.35, 3.6, 1.20, 1.05, 0.80, 0.70, {1}};
constexpr Species kKanpachi{"kanpachi", "カンパチ", 1, 180, 210, kCarangiform, Habit::Cruiser, 140, 172, 1.7, 1.50, 0.21, 0.36,
                            0.18, 0.72, 0.32, 0.95, 0.31, 0.63, 0.35, 3.4, 1.20, 1.00, 0.75, 0.70, {1}};
constexpr Species kAji{"aji", "マアジ", 1, 54, 66, kCarangiform, Habit::Cruiser, 88, 116, 2.1, 2.60, 0.13, 0.46,
                       0.22, 0.72, 0.34, 0.94, 0.26, 0.62, 0.45, 3.2, 1.15, 1.05, 0.90, 1.00, {1}};
constexpr Species kPenguin{"emperor_penguin", "コウテイペンギン", 1, 100, 118, kChelonian, Habit::Cruiser, 120, 160, 1.7, 1.90, 0.20, 0.62,
                           0.05, 0.62, 0.32, 0.96, 0.36, 0.80, 0.35, 3.4, 1.10, 0.75, 0.60, 0.80, {1}};
constexpr Species kBeluga{"beluga", "シロイルカ", 1, 330, 380, kCetacean, Habit::Cruiser, 72, 96, 1.4, 0.72, 0.46, 0.42,
                          0.12, 0.62, 0.34, 0.95, 0.27, 0.58, 0.12, 3.0, 0.90, 0.90, 0.50, 0.30, {1}};
constexpr Species kMola{"mola", "マンボウ", 1, 230, 270, kReefGlider, Habit::Cruiser, 30, 44, 1.3, 0.42, 0.80, 0.24,
                        0.10, 0.55, 0.34, 0.92, 0.95, 0.50, 0.0, 0.0, 1.10, 0.0, 0.0, 0.35, {1}};
constexpr Species kEagleRay{"eagle_ray", "マダラトビエイ", 1, 180, 215, kRajiform, Habit::Cruiser, 72, 98, 1.5, 0.85, 0.50, 0.38,
                            0.16, 0.74, 0.32, 0.96, 0.40, 0.86, 0.0, 3.2, 1.10, 0.70, 0.50, 0.35, {1}};
constexpr Species kHaze{"haze", "ダテハゼ", 1, 40, 50, kBenthic, Habit::Bottom, 10, 16, 2.4, 1.80, 0.22, 0.28,
                        0.88, 1.00, 0.82, 0.95, 0.26, 0.40, 0.70, 0.0, 1.20, 0.0, 0.0, 0.40, {1}};
constexpr Species kNapoleon{"napoleon", "ナポレオンフィッシュ", 1, 180, 215, kCarangiform, Habit::Reef, 34, 50, 1.6, 0.95, 0.34, 0.36,
                            0.28, 0.84, 0.36, 0.95, 0.46, 0.56, 0.35, 0.0, 1.10, 0.0, 0.0, 0.60, {1}};
constexpr Species kHumpback{"humpback", "ザトウクジラ", 1, 800, 880, kCetacean, Habit::Leviathan, 84, 98, 1.0, 0.24, 1.9, 0.16,
                            0.26, 0.60, 0.26, 0.94, 0.27, 0.42, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, {1}};
constexpr Species kGrandShark{"whale_shark", "ジンベエザメ", 1, 520, 580, kCarangiform, Habit::Cruiser, 58, 70, 1.2, 0.34, 1.20, 0.22,
                              0.08, 0.42, 0.34, 0.84, 0.26, 0.58, 0.0, 0.0, 0.80, 0.0, 0.0, 0.35, {1},
                              0.0, 0.22, 0.0, 0, 0, 0, true};
constexpr Species like(Species sp, int count, double lo, double hi, std::array<int, 6> groups, const char* name = nullptr) {
  sp.count = count;
  sp.szLo = lo;
  sp.szHi = hi;
  sp.groups = groups;
  if (name) sp.name = name;
  return sp;
}

// Sizes are body lengths in world units as drawn at depth 0.78, true to life within each habitat: a view is about
// 7.5 m wide on the reef, 6.5 m on the rocky shore, 5 m in the rivers, 4.5 m in the planted tank, 26 m in the
// open sea and 22 m in the Cretaceous. Anything drawn elsewhere in depth is scaled by depthScale().
constexpr std::array<Species, 17> kReefSpecies{{
    {"manta", "マンタ", 2, 400, 480, kRajiform, Habit::Cruiser, 84, 106, 1.35, 0.62, 0.70, 0.34,
     0.08, 0.56, 0.30, 0.96, 0.50, 0.92, 0.0, 0.0, 1.0, 0.0, 0.0, 0.30, {1, 1, 0, 0}},
    {"sea_turtle", "アオウミガメ", 2, 159, 191, kChelonian, Habit::Cruiser, 45, 60, 1.5, 0.72, 0.55, 0.50,
     0.08, 0.66, 0.30, 0.96, 0.47, 0.85, 0.15, 0.0, 1.0, 0.0, 0.0, 0.75, {1, 1, 0, 0}},
    {"blue_tang", "ナンヨウハギ", 6, 52, 64, kCarangiform, Habit::Reef, 35, 54, 2.1, 2.1, 0.17, 0.55,
     0.25, 0.86, 0.30, 0.96, 0.48, 0.60, 0.65, 3.6, 1.15, 0.42, 0.55, 1.0, {6, 0, 0, 0}},
    {"clownfish", "カクレクマノミ", 7, 37, 47, kCarangiform, Habit::Reef, 23, 39, 2.5, 3.0, 0.12, 0.70,
     0.58, 0.98, 0.36, 0.96, 0.55, 0.38, 0.45, 3.0, 1.2, 0.14, 0.40, 1.0, {3, 2, 2, 0}},
    {"moorish_idol", "ツノダシ", 5, 59, 73, kReefGlider, Habit::Reef, 32, 47, 1.9, 1.6, 0.24, 0.45,
     0.28, 0.86, 0.30, 0.96, 0.72, 0.62, 0.75, 3.2, 1.2, 0.40, 0.55, 0.9, {3, 2, 0, 0}},
    {"emperor_angel", "タテジマキンチャクダイ", 4, 63, 77, kCarangiform, Habit::Reef, 26, 39, 1.9, 1.4, 0.26,
     0.45, 0.40, 0.95, 0.30, 0.96, 0.62, 0.55, 0.55, 0.0, 1.3, 0.0, 0.0, 0.9, {1, 1, 1, 1}},
    {"silver_jack", "ギンガメアジ", 18, 79, 97, kCarangiform, Habit::Cruiser, 104, 125, 1.8, 1.75, 0.20, 0.38,
     0.08, 0.62, 0.30, 0.94, 0.42, 0.74, 0.50, 3.8, 1.25, 1.05, 0.80, 0.8, {18, 0, 0, 0}},
    {"cleaner_shrimp", "アカシマシラヒゲエビ", 4, 36, 46, kBenthic, Habit::Crawler, 4, 9, 1.4, 1.40, 0.28, 0.08,
     0.72, 0.96, 0.82, 0.96, 0.34, 0.36, 0.0, 0.0, 0.90, 0.0, 0.0, 0.25, {2, 1, 1, 0}},
    {"starfish", "ヒトデ", 3, 44, 58, kBenthic, Habit::Crawler, 0.4, 0.7, 1.0, 0.18, 1.50, 0.04,
     0.80, 0.98, 0.85, 0.97, 0.36, 0.50, 0.0, 0.0, 0.80, 0.0, 0.0, 0.0, {1, 1, 1, 0}},
    {"bera", "ベラ", 4, 46, 60, kCarangiform, Habit::Reef, 34, 52, 2.0, 2.30, 0.15, 0.52,
     0.40, 0.92, 0.36, 0.95, 0.30, 0.56, 0.60, 2.8, 1.15, 0.24, 0.35, 1.0, {2, 2, 0, 0}},
    {"whale_shark", "ジンベエザメ", 1, 430, 475, kCarangiform, Habit::Cruiser, 58, 68, 1.2, 0.34, 1.20, 0.22,
     0.08, 0.38, 0.30, 0.60, 0.26, 0.58, 0.0, 0.0, 0.80, 0.0, 0.0, 0.35, {1, 0, 0, 0, 0, 0},
     0.0, 0.22, 0.0, 0, 0, 0, true},
    {"hammerhead", "アカシュモクザメ", 2, 185, 215, kCarangiform, Habit::Cruiser, 95, 118, 1.65, 1.15, 0.30, 0.34,
     0.14, 0.56, 0.30, 0.68, 0.26, 0.64, 0.20, 3.6, 1.15, 0.95, 0.65, 0.60, {2, 0, 0, 0, 0, 0}},
    {"harisenbon", "ハリセンボン", 3, 54, 68, kCarangiform, Habit::Reef, 24, 38, 2.2, 2.40, 0.15, 0.42,
     0.34, 0.88, 0.42, 0.96, 0.46, 0.36, 0.30, 0.0, 1.20, 0.0, 0.0, 0.90, {1, 1, 1, 0, 0, 0},
     0.0, 1.20},
    {"minokasago", "ハナミノカサゴ", 3, 62, 78, kReefGlider, Habit::Reef, 14, 24, 1.6, 1.10, 0.36, 0.34,
     0.46, 0.92, 0.44, 0.96, 0.68, 0.52, 0.20, 0.0, 1.25, 0.0, 0.0, 0.65, {1, 1, 1, 0, 0, 0},
     0.0, 0.38},
    {"utsubo", "ウツボ", 2, 118, 145, kAnguilliform, Habit::Lair, 22, 32, 1.8, 1.35, 0.32, 0.34,
     0.68, 0.96, 0.50, 0.95, 0.14, 0.38, 0.15, 0.0, 1.05, 0.0, 0.0, 0.70, {1, 1, 0, 0, 0, 0}},
    like(kEagleRay, 3, 190, 225, {2, 1}), like(kHaze, 4, 36, 44, {1, 1, 1, 1}),
}};

constexpr std::array<Species, 28> kIsoSpecies{{
    {"kue", "クエ", 2, 223, 267, kCarangiform, Habit::Lair, 39, 49, 1.5, 0.75, 0.50, 0.40,
     0.60, 0.97, 0.32, 0.96, 0.42, 0.72, 0.55, 0.0, 0.8, 0.0, 0.0, 0.0, {1, 1, 0, 0}},
    {"ishidai", "イシダイ", 4, 94, 116, kCarangiform, Habit::Reef, 63, 91, 2.0, 2.0, 0.17, 0.50,
     0.28, 0.88, 0.32, 0.96, 0.60, 0.60, 0.60, 3.4, 1.15, 0.36, 0.50, 1.0, {2, 2, 0, 0}},
    {"ishigakidai", "イシガキダイ", 4, 94, 116, kCarangiform, Habit::Reef, 59, 86, 2.0, 1.9, 0.18, 0.50,
     0.34, 0.92, 0.32, 0.96, 0.60, 0.60, 0.60, 3.2, 1.2, 0.30, 0.45, 1.0, {2, 2, 0, 0}},
    {"gure", "グレ（メジナ）", 8, 77, 95, kCarangiform, Habit::Cruiser, 79, 106, 2.4, 2.4, 0.15, 0.55,
     0.05, 0.50, 0.32, 0.96, 0.48, 0.52, 0.55, 3.8, 1.2, 0.78, 0.78, 1.2, {8, 0, 0, 0}},
    {"hiramasa", "ヒラマサ", 5, 173, 207, kCarangiform, Habit::Cruiser, 201, 240, 1.55, 1.35, 0.22, 0.34,
     0.10, 0.60, 0.32, 0.94, 0.30, 0.62, 0.35, 3.6, 1.25, 1.10, 0.80, 0.5, {5, 0, 0, 0}},
    {"kasago", "カサゴ", 4, 67, 81, kCarangiform, Habit::Bottom, 12, 19, 2.6, 1.5, 0.26, 0.40,
     0.86, 1.00, 0.80, 0.97, 0.42, 0.40, 0.70, 0.0, 1.2, 0.0, 0.0, 0.5, {1, 1, 1, 1}},
    {"aoriika", "アオリイカ", 4, 86, 105, kCephalopod, Habit::Reef, 41, 59, 1.9, 1.3, 0.30, 0.34,
     0.20, 0.70, 0.36, 0.96, 0.26, 0.62, 0.0, 4.0, 1.3, 0.55, 0.55, 0.35, {2, 2, 0, 0}},
    {"sardine", "マイワシ（イワシ玉）", 20, 38, 46, kCarangiform, Habit::BaitBall, 135, 165, 1.9, 3.80, 0.09, 0.55,
     0.14, 0.56, 0.56, 0.90, 0.24, 0.66, 0.30, 2.6, 1.25, 1.05, 0.80, 0.9, {20, 0, 0, 0}},
    {"suzuki", "スズキ", 3, 155, 192, kCarangiform, Habit::Cruiser, 98, 124, 2.0, 1.45, 0.22, 0.38,
     0.14, 0.58, 0.42, 0.94, 0.28, 0.68, 0.40, 3.4, 1.20, 0.85, 0.65, 0.8, {3, 0, 0, 0}},
    {"chinu", "チヌ（クロダイ）", 4, 96, 118, kCarangiform, Habit::Reef, 56, 82, 2.0, 1.85, 0.19, 0.48,
     0.34, 0.90, 0.34, 0.96, 0.52, 0.58, 0.55, 3.2, 1.15, 0.35, 0.48, 1.0, {2, 2, 0, 0}},
    {"bora", "ボラ", 5, 92, 114, kCarangiform, Habit::Cruiser, 82, 108, 1.9, 1.75, 0.20, 0.36,
     0.05, 0.28, 0.34, 0.94, 0.28, 0.66, 0.45, 3.6, 1.15, 0.85, 0.72, 0.9, {5, 0, 0, 0},
     0.0, 0.0, 0.0, 0, 0, 0, true},
    {"bera", "ベラ", 4, 48, 62, kCarangiform, Habit::Reef, 34, 52, 2.0, 2.30, 0.15, 0.52,
     0.42, 0.92, 0.36, 0.95, 0.30, 0.56, 0.60, 2.8, 1.15, 0.24, 0.35, 1.0, {2, 2, 0, 0}},
    {"kisu", "シロギス", 5, 52, 66, kCarangiform, Habit::Cruiser, 40, 58, 2.1, 2.00, 0.17, 0.34,
     0.74, 0.95, 0.44, 0.95, 0.24, 0.60, 0.55, 3.4, 1.15, 0.72, 0.68, 0.95, {3, 2, 0, 0}},
    {"hirame", "ヒラメ", 2, 116, 148, kFlatfish, Habit::Bottom, 28, 42, 2.5, 1.35, 0.28, 0.26,
     0.90, 1.00, 0.78, 0.96, 0.22, 0.56, 0.60, 0.0, 1.10, 0.0, 0.0, 0.85, {1, 1, 0, 0},
     0.0, 0.12},
    {"karei", "マコガレイ", 2, 88, 112, kFlatfish, Habit::Bottom, 24, 36, 2.2, 1.40, 0.28, 0.24,
     0.91, 1.00, 0.78, 0.96, 0.22, 0.54, 0.55, 0.0, 1.10, 0.0, 0.0, 0.80, {1, 1, 0, 0},
     0.0, 0.12},
    {"iseebi", "イセエビ", 2, 78, 96, kBenthic, Habit::Crawler, 8, 14, 1.5, 1.10, 0.35, 0.08,
     0.82, 0.98, 0.82, 0.96, 0.34, 0.40, 0.0, 0.0, 1.00, 0.0, 0.0, 0.3, {1, 1, 0, 0}},
    {"crab", "イワガニ", 3, 44, 56, kBenthic, Habit::Crawler, 18, 25, 1.4, 1.80, 0.22, 0.06,
     0.80, 0.98, 0.84, 0.97, 0.42, 0.35, 0.0, 0.0, 0.95, 0.0, 0.0, 0.3, {1, 1, 1, 0}},
    {"starfish", "ヒトデ", 3, 46, 58, kBenthic, Habit::Crawler, 0.4, 0.7, 1.0, 0.18, 1.50, 0.04,
     0.82, 0.99, 0.86, 0.97, 0.36, 0.50, 0.0, 0.0, 0.80, 0.0, 0.0, 0.0, {1, 1, 1, 0}},
    {"nekozame", "ネコザメ", 2, 112, 136, kCarangiform, Habit::Bottom, 22, 34, 1.7, 1.15, 0.34, 0.28,
     0.80, 0.98, 0.76, 0.95, 0.26, 0.54, 0.35, 0.0, 1.15, 0.0, 0.0, 0.65, {1, 1, 0, 0, 0, 0}},
    {"sawshark", "ノコギリザメ", 2, 132, 160, kCarangiform, Habit::Bottom, 34, 48, 1.8, 1.10, 0.36, 0.30,
     0.74, 0.95, 0.72, 0.94, 0.22, 0.58, 0.30, 0.0, 1.15, 0.0, 0.0, 0.70, {1, 1, 0, 0, 0, 0}},
    {"harisenbon", "ハリセンボン", 2, 56, 70, kCarangiform, Habit::Reef, 24, 38, 2.2, 2.40, 0.15, 0.42,
     0.36, 0.88, 0.42, 0.96, 0.46, 0.36, 0.30, 0.0, 1.20, 0.0, 0.0, 0.90, {1, 1, 0, 0, 0, 0},
     0.0, 1.20},
    {"utsubo", "ウツボ", 2, 122, 150, kAnguilliform, Habit::Lair, 22, 32, 1.8, 1.35, 0.32, 0.34,
     0.68, 0.96, 0.50, 0.95, 0.14, 0.38, 0.15, 0.0, 1.05, 0.0, 0.0, 0.70, {1, 1, 0, 0, 0, 0}},
    {"anago", "マアナゴ", 2, 104, 128, kAnguilliform, Habit::Bottom, 26, 38, 1.9, 1.55, 0.25, 0.28,
     0.82, 0.98, 0.76, 0.95, 0.12, 0.38, 0.20, 0.0, 1.10, 0.0, 0.0, 0.75, {1, 1, 0, 0, 0, 0}},
    {"minokasago", "ハナミノカサゴ", 2, 64, 80, kReefGlider, Habit::Reef, 14, 24, 1.6, 1.10, 0.36, 0.34,
     0.46, 0.92, 0.44, 0.96, 0.68, 0.52, 0.20, 0.0, 1.25, 0.0, 0.0, 0.65, {1, 1, 0, 0, 0, 0},
     0.0, 0.38},
    like(kBuri, 5, 180, 215, {3, 2}), like(kKanpachi, 4, 175, 210, {2, 2}),
    like(kAji, 16, 62, 76, {16}), like(kHaze, 4, 40, 50, {1, 1, 1, 1}),
}};

constexpr std::array<Species, 8> kGenryuSpecies{{
    {"iwana", "イワナ", 8, 88, 108, kCarangiform, Habit::Stream, 51, 69, 2.6, 2.2, 0.16, 0.50,
     0.40, 0.95, 0.32, 0.96, 0.24, 0.62, 0.45, 2.6, 1.3, 0.12, 0.08, 1.1, {1, 1, 2, 2, 2, 0},
     0.32, 1.15, 0.025, 2, 124, 140},
    {"yamame", "ヤマメ", 10, 72, 92, kCarangiform, Habit::Stream, 60, 82, 2.9, 2.7, 0.12, 0.55,
     0.14, 0.68, 0.32, 0.96, 0.26, 0.62, 0.55, 3.0, 1.25, 0.20, 0.14, 1.3, {4, 3, 3, 0, 0, 0},
     0.32, 1.50, 0.11},
    {"rainbow_trout", "ニジマス", 5, 104, 127, kCarangiform, Habit::Cruiser, 92, 116, 2.1, 1.9, 0.18, 0.42,
     0.16, 0.70, 0.32, 0.96, 0.27, 0.66, 0.50, 3.4, 1.25, 0.60, 0.40, 1.0, {3, 2, 0, 0, 0, 0},
     0.0, 1.40, 0.05},
    {"kajika", "カジカ", 6, 46, 58, kCarangiform, Habit::Bottom, 10, 15, 2.6, 1.6, 0.24, 0.30,
     0.88, 1.00, 0.80, 0.97, 0.30, 0.40, 0.70, 0.0, 1.2, 0.0, 0.0, 0.45, {1, 1, 1, 1, 1, 1}},
    {"kawamasu", "カワマス", 5, 74, 94, kCarangiform, Habit::Stream, 48, 68, 2.6, 2.3, 0.15, 0.50,
     0.34, 0.84, 0.36, 0.96, 0.25, 0.62, 0.48, 2.8, 1.28, 0.16, 0.10, 1.15, {3, 2, 0, 0, 0, 0},
     0.14, 1.25, 0.04},
    {"sakuramasu", "サクラマス", 3, 112, 136, kCarangiform, Habit::Stream, 64, 86, 2.5, 2.0, 0.17, 0.48,
     0.24, 0.72, 0.34, 0.95, 0.26, 0.65, 0.50, 3.0, 1.25, 0.22, 0.14, 1.10, {2, 1, 0, 0, 0, 0},
     0.12, 1.05, 0.04},
    {"brown_trout", "ブラウントラウト", 3, 98, 122, kCarangiform, Habit::Stream, 54, 74, 2.5, 2.1, 0.17, 0.48,
     0.36, 0.86, 0.36, 0.96, 0.26, 0.64, 0.48, 2.8, 1.28, 0.18, 0.12, 1.10, {1, 2, 0, 0, 0, 0},
     0.10, 1.15, 0.03},
    {"unagi", "ニホンウナギ", 2, 96, 118, kAnguilliform, Habit::Bottom, 22, 34, 2.0, 1.6, 0.24, 0.28,
     0.84, 0.99, 0.78, 0.96, 0.12, 0.38, 0.20, 0.0, 1.10, 0.0, 0.0, 0.65, {1, 1, 0, 0, 0, 0}},
}};

constexpr std::array<Species, 10> kKushiroSpecies{{
    {"itou", "イトウ", 2, 212, 248, kCarangiform, Habit::Stream, 45, 58, 2.2, 0.85, 0.42, 0.36,
     0.42, 0.90, 0.32, 0.96, 0.21, 0.70, 0.50, 0.0, 0.9, 0.0, 0.0, 0.25, {1, 1, 0, 0, 0, 0},
     0.44, 0.42, 0.0, 2, 212, 248},
    {"amemasu", "アメマス", 6, 86, 110, kCarangiform, Habit::Stream, 50, 68, 2.4, 2.0, 0.17, 0.48,
     0.30, 0.86, 0.32, 0.96, 0.24, 0.62, 0.50, 3.0, 1.25, 0.22, 0.14, 1.0, {3, 3, 0, 0, 0, 0},
     0.08, 1.10, 0.04},
    {"rainbow_trout", "ニジマス", 5, 101, 129, kCarangiform, Habit::Cruiser, 86, 112, 2.1, 1.9, 0.18, 0.42,
     0.14, 0.72, 0.32, 0.96, 0.27, 0.66, 0.50, 3.4, 1.25, 0.60, 0.40, 1.0, {3, 2, 0, 0, 0, 0},
     0.08, 1.30, 0.05},
    {"yamame", "ヤマメ", 6, 72, 92, kCarangiform, Habit::Stream, 62, 84, 2.9, 2.7, 0.12, 0.55,
     0.12, 0.66, 0.32, 0.96, 0.26, 0.62, 0.55, 3.0, 1.25, 0.20, 0.14, 1.3, {3, 3, 0, 0, 0, 0},
     0.0, 1.50, 0.10},
    {"kajika", "カジカ", 6, 46, 58, kCarangiform, Habit::Bottom, 10, 15, 2.6, 1.6, 0.24, 0.30,
     0.88, 1.00, 0.80, 0.97, 0.30, 0.40, 0.70, 0.0, 1.2, 0.0, 0.0, 0.45, {1, 1, 1, 1, 1, 1}},
    {"benizake", "ベニザケ", 6, 118, 142, kCarangiform, Habit::Cruiser, 78, 102, 2.1, 1.85, 0.19, 0.42,
     0.16, 0.64, 0.34, 0.94, 0.27, 0.66, 0.45, 3.6, 1.20, 0.72, 0.50, 0.85, {3, 3, 0, 0, 0, 0},
     0.12, 1.10},
    {"sake", "シロザケ", 5, 126, 152, kCarangiform, Habit::Cruiser, 72, 96, 2.0, 1.75, 0.21, 0.40,
     0.20, 0.72, 0.34, 0.94, 0.27, 0.68, 0.42, 3.6, 1.20, 0.70, 0.48, 0.80, {3, 2, 0, 0, 0, 0},
     0.10, 0.95},
    {"sakuramasu", "サクラマス", 4, 110, 134, kCarangiform, Habit::Stream, 64, 86, 2.5, 2.0, 0.17, 0.48,
     0.24, 0.72, 0.34, 0.95, 0.26, 0.65, 0.50, 3.0, 1.25, 0.22, 0.14, 1.10, {2, 2, 0, 0, 0, 0},
     0.10, 1.05, 0.04},
    {"brown_trout", "ブラウントラウト", 4, 102, 128, kCarangiform, Habit::Stream, 54, 74, 2.5, 2.1, 0.17, 0.48,
     0.34, 0.84, 0.36, 0.96, 0.26, 0.64, 0.48, 2.8, 1.28, 0.18, 0.12, 1.10, {2, 2, 0, 0, 0, 0},
     0.08, 1.15, 0.03},
    {"unagi", "ニホンウナギ", 2, 104, 128, kAnguilliform, Habit::Bottom, 22, 34, 2.0, 1.6, 0.24, 0.28,
     0.84, 0.99, 0.78, 0.96, 0.12, 0.38, 0.20, 0.0, 1.10, 0.0, 0.0, 0.65, {1, 1, 0, 0, 0, 0}},
}};

// Sizes of the raised fish run from juvenile to trophy; kBreeds maps centimetres onto them.
constexpr std::array<Species, 5> kAmazonSpecies{{
    {"arowana", "アジアアロワナ・紅龍", 2, 103, 185, kCarangiform, Habit::Cruiser, 33, 42, 4.4, 1.15, 0.34, 0.36,
     0.05, 0.335, 0.32, 0.96, 0.33, 0.62, 0.15, 0.0, 1.0, 0.0, 0.0, 1.1, {1, 1, 0, 0, 0, 0},
     0.0, 0.42, 0.0, 0, 0, 0, true},
    {"pirarucu", "ピラルク", 1, 176, 330, kCarangiform, Habit::Cruiser, 22, 28, 2.4, 0.46, 0.65, 0.40,
     0.46, 0.86, 0.32, 0.94, 0.27, 0.66, 0.0, 0.0, 0.3, 0.0, 0.0, 0.7, {1, 0, 0, 0, 0, 0},
     0.0, 0.16},
    {"piranha", "ピラニア・ナッテリー", 9, 48, 74, kCarangiform, Habit::Cruiser, 39, 53, 3.4, 2.7, 0.13, 0.50,
     0.38, 0.68, 0.32, 0.96, 0.58, 0.55, 0.60, 3.6, 1.05, 1.15, 0.95, 1.25, {9, 0, 0, 0, 0, 0},
     0.0, 0.55},
    {"barramundi", "バラマンディ", 2, 72, 145, kCarangiform, Habit::Lair, 28, 35, 3.8, 1.25, 0.30, 0.42,
     0.60, 0.94, 0.32, 0.96, 0.44, 0.66, 0.35, 0.0, 0.8, 0.0, 0.0, 0.95, {1, 1, 0, 0, 0, 0},
     0.0, 0.38},
    {"puffer", "ミドリフグ", 4, 39, 64, kCarangiform, Habit::Reef, 18, 27, 2.4, 2.8, 0.13, 0.42,
     0.34, 0.92, 0.40, 0.98, 0.40, 0.34, 0.30, 0.0, 1.2, 0.0, 0.0, 1.0, {1, 1, 1, 1, 0, 0},
     0.0, 1.30},
}};
enum AmazonIndex { kArowana = 0, kPirarucu = 1, kPiranha = 2, kBarramundi = 3, kPuffer = 4 };

constexpr std::array<Species, 8> kOceanSpecies{{
    {"blue_whale", "シロナガスクジラ", 1, 1436, 1524, kCetacean, Habit::Leviathan, 93, 103, 1.0, 0.17, 2.4, 0.12,
     0.34, 0.58, 0.24, 0.96, 0.25, 0.41, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, {1, 0, 0, 0, 0, 0}},
    {"orca", "シャチ", 2, 446, 534, kCetacean, Habit::Cruiser, 100, 115, 1.5, 0.60, 0.55, 0.46,
     0.06, 0.56, 0.24, 0.96, 0.36, 0.48, 0.0, 3.0, 0.55, 1.10, 0.55, 0.0, {2, 0, 0, 0, 0, 0}},
    {"dolphin", "バンドウイルカ", 6, 207, 243, kCetacean, Habit::Cruiser, 180, 212, 1.6, 1.30, 0.24, 0.55,
     0.05, 0.64, 0.32, 0.98, 0.32, 0.88, 0.35, 3.6, 0.95, 1.20, 0.75, 0.0, {6, 0, 0, 0, 0, 0}},
    {"silver_jack", "ギンガメアジ", 14, 45, 55, kCarangiform, Habit::Cruiser, 82, 98, 1.7, 1.9, 0.17, 0.36,
     0.20, 0.74, 0.32, 0.94, 0.42, 0.74, 0.50, 4.4, 1.05, 1.10, 1.15, 0.8, {14, 0, 0, 0, 0, 0}},
    {"whale_shark", "ジンベエザメ", 1, 650, 720, kCarangiform, Habit::Leviathan, 68, 78, 1.0, 0.26, 1.6, 0.22,
     0.22, 0.52, 0.34, 0.92, 0.26, 0.58, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, {1, 0, 0, 0, 0, 0}},
    {"hammerhead", "アカシュモクザメ", 4, 215, 255, kCarangiform, Habit::Cruiser, 108, 132, 1.65, 1.15, 0.28, 0.38,
     0.16, 0.68, 0.32, 0.92, 0.26, 0.64, 0.20, 3.8, 1.10, 1.05, 0.72, 0.65, {4, 0, 0, 0, 0, 0}},
    like(kBluefin, 6, 132, 156, {6}), like(kMola, 2, 140, 170, {1, 1}),
}};
enum OceanIndex { kBlueWhale = 0, kOrca = 1, kDolphin = 2 };

constexpr std::array<Species, 7> kCretaceousSpecies{{
    {"mosasaurus", "モササウルス", 1, 979, 1061, kCarangiform, Habit::Leviathan, 85, 96, 1.0, 0.30, 1.4, 0.40,
     0.24, 0.50, 0.24, 0.96, 0.26, 0.35, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, {1, 0, 0, 0, 0, 0}},
    {"elasmosaurus", "エラスモサウルス", 2, 741, 819, kPlesiosaur, Habit::Cruiser, 81, 97, 1.3, 0.46, 0.62, 0.34,
     0.10, 0.50, 0.24, 0.96, 0.32, 0.33, 0.0, 0.0, 1.0, 0.0, 0.0, 0.25, {1, 1, 0, 0, 0, 0},
     0.0, 0.0, 0.0, 0, 0, 0, true},
    {"archelon", "アルケロン", 2, 313, 367, kChelonian, Habit::Cruiser, 36, 44, 1.4, 0.52, 0.60, 0.40,
     0.15, 0.56, 0.32, 0.96, 0.50, 0.38, 0.10, 0.0, 1.0, 0.0, 0.0, 0.45, {1, 1, 0, 0, 0, 0},
     0.0, 0.0, 0.0, 0, 0, 0, true},
    {"kronosaurus", "クロノサウルス", 1, 658, 742, kPlesiosaur, Habit::Cruiser, 69, 84, 1.3, 0.44, 0.70, 0.32,
     0.62, 0.95, 0.24, 0.96, 0.30, 0.31, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, {1, 0, 0, 0, 0, 0},
     0.0, 0.0, 0.0, 0, 0, 0, true},
    {"ichthyosaurus", "イクチオサウルス", 5, 180, 220, kCarangiform, Habit::Cruiser, 141, 165, 1.6, 1.25, 0.24, 0.50,
     0.06, 0.66, 0.32, 0.98, 0.34, 0.46, 0.35, 3.6, 0.95, 1.20, 0.75, 0.6, {5, 0, 0, 0, 0, 0}},
    {"ammonite", "巨大アンモナイト", 7, 75, 95, kCephalopod, Habit::Drifter, 11, 17, 1.0, 0.55, 0.90, 0.10,
     0.42, 0.93, 0.34, 0.94, 0.62, 0.40, 0.0, 0.0, 1.2, 0.0, 0.0, 0.0, {2, 1, 1, 1, 1, 1}},
    {"xiphactinus", "シファクティヌス", 2, 285, 335, kCarangiform, Habit::Cruiser, 120, 142, 1.7, 1.00, 0.30, 0.40,
     0.22, 0.74, 0.32, 0.96, 0.34, 0.28, 0.40, 3.4, 1.0, 0.90, 0.55, 0.8, {2, 0, 0, 0, 0, 0}},
}};
enum CretaceousIndex { kMosasaurus = 0, kKronosaurus = 3, kIchthyosaurus = 4 };

constexpr std::array<Species, 12> kNightSpecies{{
    {"sardine", "マイワシ（イワシ玉）", 68, 42, 52, kCarangiform, Habit::BaitBall, 135, 165, 1.9, 3.80, 0.09, 0.55,
     0.14, 0.56, 0.56, 0.90, 0.24, 0.66, 0.30, 2.6, 1.25, 1.05, 0.80, 0.9, {68, 0, 0, 0}},
    {"hotaruika", "ホタルイカ", 22, 34, 44, kCephalopod, Habit::Cruiser, 42, 60, 1.8, 1.80, 0.24, 0.42,
     0.18, 0.78, 0.36, 0.94, 0.28, 0.58, 0.0, 4.2, 1.20, 0.85, 0.80, 0.4, {12, 10, 0, 0}},
    {"crystal_jelly", "オワンクラゲ", 6, 88, 126, kMedusa, Habit::Medusa, 14, 22, 1.0, 0.22, 1.10, 0.10,
     0.12, 0.68, 0.38, 0.94, 0.65, 0.50, 0.0, 0.0, 1.10, 0.0, 0.0, 0.0, {2, 2, 2, 0}},
    {"comb_jelly", "カブトクラゲ", 7, 64, 92, kMedusa, Habit::Medusa, 12, 19, 1.0, 0.20, 1.15, 0.10,
     0.14, 0.74, 0.42, 0.95, 0.72, 0.48, 0.0, 0.0, 1.05, 0.0, 0.0, 0.0, {3, 2, 2, 0}},
    {"suzuki", "スズキ", 3, 165, 205, kCarangiform, Habit::Cruiser, 98, 124, 2.0, 1.45, 0.22, 0.38,
     0.14, 0.58, 0.44, 0.94, 0.28, 0.68, 0.40, 3.4, 1.20, 0.85, 0.65, 0.8, {3, 0, 0, 0}},
    {"anglerfish", "チョウチンアンコウ", 2, 115, 148, kCarangiform, Habit::Lair, 26, 36, 1.7, 0.85, 0.48, 0.36,
     0.62, 0.92, 0.48, 0.92, 0.56, 0.52, 0.45, 0.0, 0.95, 0.0, 0.0, 0.65, {1, 1, 0, 0}},
    {"hirame", "ヒラメ", 2, 120, 152, kFlatfish, Habit::Bottom, 28, 42, 2.5, 1.35, 0.28, 0.26,
     0.90, 1.00, 0.78, 0.96, 0.22, 0.56, 0.60, 0.0, 1.10, 0.0, 0.0, 0.85, {1, 1, 0, 0},
     0.0, 0.12},
    {"iseebi", "イセエビ", 2, 82, 102, kBenthic, Habit::Crawler, 8, 14, 1.5, 1.10, 0.35, 0.08,
     0.82, 0.98, 0.82, 0.96, 0.34, 0.40, 0.0, 0.0, 1.00, 0.0, 0.0, 0.3, {1, 1, 0, 0}},
    {"cleaner_shrimp", "アカシマシラヒゲエビ", 3, 38, 48, kBenthic, Habit::Crawler, 4, 9, 1.4, 1.40, 0.28, 0.08,
     0.72, 0.96, 0.84, 0.97, 0.34, 0.36, 0.0, 0.0, 0.90, 0.0, 0.0, 0.25, {2, 1, 0, 0}},
    {"sawshark", "ノコギリザメ", 2, 136, 165, kCarangiform, Habit::Bottom, 32, 46, 1.8, 1.10, 0.36, 0.30,
     0.72, 0.94, 0.72, 0.94, 0.22, 0.58, 0.30, 0.0, 1.15, 0.0, 0.0, 0.70, {1, 1, 0, 0, 0, 0}},
    {"anago", "マアナゴ", 3, 108, 134, kAnguilliform, Habit::Bottom, 26, 38, 1.9, 1.55, 0.25, 0.28,
     0.80, 0.98, 0.76, 0.95, 0.12, 0.38, 0.20, 2.8, 1.10, 0.30, 0.35, 0.75, {2, 1, 0, 0, 0, 0}},
    {"minokasago", "ハナミノカサゴ", 2, 66, 82, kReefGlider, Habit::Reef, 14, 24, 1.6, 1.10, 0.36, 0.34,
     0.42, 0.88, 0.46, 0.95, 0.68, 0.52, 0.20, 0.0, 1.25, 0.0, 0.0, 0.65, {1, 1, 0, 0, 0, 0},
     0.0, 0.38},
}};

constexpr std::array<Species, 5> kArcticSpecies{{
    {"polar_bear", "ホッキョクグマ", 1, 235, 255, kQuadruped, Habit::Cruiser, 58, 74, 1.35, 0.85, 0.48, 0.16,
     0.08, 0.30, 0.62, 0.94, 0.42, 0.52, 0.0, 0.0, 1.00, 0.0, 0.0, 0.40, {1, 0, 0, 0, 0, 0},
     0.0, 0.36, 0.0, 0, 0, 0, true},
    {"narwhal", "イッカク", 4, 380, 435, kCetacean, Habit::Cruiser, 76, 96, 1.45, 0.65, 0.52, 0.38,
     0.22, 0.68, 0.36, 0.94, 0.28, 0.56, 0.15, 3.2, 0.85, 1.05, 0.55, 0.30, {2, 2, 0, 0, 0, 0}},
    {"seal", "ゴマフアザラシ", 5, 135, 162, kCarangiform, Habit::Cruiser, 110, 142, 1.75, 1.65, 0.22, 0.52,
     0.14, 0.76, 0.42, 0.96, 0.32, 0.72, 0.35, 3.4, 1.05, 0.90, 0.65, 0.85, {3, 2, 0, 0, 0, 0}},
    {"sardine", "北極イワシ群", 32, 36, 44, kCarangiform, Habit::BaitBall, 135, 165, 1.9, 3.80, 0.09, 0.55,
     0.14, 0.56, 0.56, 0.90, 0.24, 0.66, 0.30, 2.6, 1.25, 1.05, 0.80, 0.9, {32, 0, 0, 0, 0, 0}},
    like(kBeluga, 3, 330, 385, {3}),
}};

constexpr std::array<Species, 10> kMangroveSpecies{{
    {"barramundi", "アカメ（バラマンディ）", 3, 135, 175, kCarangiform, Habit::Lair, 36, 48, 2.8, 1.15, 0.34, 0.40,
     0.42, 0.88, 0.36, 0.94, 0.40, 0.62, 0.35, 0.0, 0.80, 0.0, 0.0, 0.85, {1, 1, 1, 0, 0, 0}, 0.30, 0.42},
    {"suzuki", "ヒラスズキ", 3, 145, 180, kCarangiform, Habit::Cruiser, 96, 122, 2.0, 1.45, 0.22, 0.38,
     0.18, 0.62, 0.42, 0.94, 0.28, 0.66, 0.40, 3.4, 1.20, 0.85, 0.65, 0.80, {3, 0, 0, 0, 0, 0}, 0.25},
    {"chinu", "ミナミクロダイ（チヌ）", 6, 88, 112, kCarangiform, Habit::Reef, 56, 82, 2.0, 1.85, 0.19, 0.48,
     0.32, 0.88, 0.36, 0.96, 0.50, 0.58, 0.55, 3.2, 1.15, 0.35, 0.48, 1.00, {3, 3, 0, 0, 0, 0}, 0.25},
    {"bora", "ボラ", 7, 84, 106, kCarangiform, Habit::Cruiser, 82, 106, 1.9, 1.75, 0.20, 0.36,
     0.06, 0.30, 0.34, 0.94, 0.28, 0.66, 0.45, 3.6, 1.15, 0.85, 0.72, 0.90, {4, 3, 0, 0, 0, 0}, 0.12, 0.0, 0.0, 0, 0, 0, true},
    {"unagi", "オオウナギ", 3, 106, 134, kAnguilliform, Habit::Bottom, 24, 36, 1.9, 1.55, 0.24, 0.28,
     0.80, 0.98, 0.76, 0.96, 0.12, 0.38, 0.20, 0.0, 1.10, 0.0, 0.0, 0.65, {1, 1, 1, 0, 0, 0}, 0.08},
    {"sardine", "汽水イワシ稚魚群", 26, 34, 42, kCarangiform, Habit::BaitBall, 130, 158, 1.9, 3.80, 0.09, 0.55,
     0.18, 0.60, 0.56, 0.90, 0.24, 0.66, 0.30, 2.6, 1.25, 1.05, 0.80, 0.90, {26, 0, 0, 0, 0, 0}},
    {"puffer", "オキナワフグ", 4, 44, 60, kCarangiform, Habit::Reef, 20, 30, 2.2, 2.50, 0.14, 0.42,
     0.34, 0.88, 0.42, 0.96, 0.42, 0.34, 0.30, 0.0, 1.20, 0.0, 0.0, 0.95, {2, 2, 0, 0, 0, 0}, 0.0, 1.25},
    {"bera", "ベラ", 4, 44, 58, kCarangiform, Habit::Reef, 34, 52, 2.0, 2.30, 0.15, 0.52,
     0.42, 0.92, 0.38, 0.95, 0.30, 0.56, 0.60, 2.8, 1.15, 0.24, 0.35, 1.00, {2, 2, 0, 0, 0, 0}},
    {"crab", "ノコギリガザミ（マングローブ蟹）", 5, 46, 60, kBenthic, Habit::Crawler, 18, 25, 1.4, 1.80, 0.22, 0.06,
     0.80, 0.98, 0.85, 0.97, 0.42, 0.35, 0.0, 0.0, 0.95, 0.0, 0.0, 0.30, {2, 2, 1, 0, 0, 0}},
    {"cleaner_shrimp", "テナガエビ", 5, 38, 48, kBenthic, Habit::Crawler, 5, 10, 1.4, 1.40, 0.28, 0.08,
     0.72, 0.96, 0.85, 0.97, 0.34, 0.36, 0.0, 0.0, 0.90, 0.0, 0.0, 0.25, {2, 2, 1, 0, 0, 0}},
}};

constexpr std::array<Species, 16> kKelpSpecies{{
    {"seal", "ゴマフアザラシ", 4, 138, 166, kCarangiform, Habit::Cruiser, 108, 138, 1.75, 1.65, 0.22, 0.52,
     0.14, 0.72, 0.42, 0.96, 0.32, 0.72, 0.35, 3.4, 1.05, 0.90, 0.65, 0.85, {2, 2, 0, 0, 0, 0}},
    {"sardine", "マイワシ群", 42, 38, 48, kCarangiform, Habit::BaitBall, 135, 165, 1.9, 3.80, 0.09, 0.55,
     0.16, 0.58, 0.56, 0.90, 0.24, 0.66, 0.30, 2.6, 1.25, 1.05, 0.80, 0.90, {42, 0, 0, 0, 0, 0}},
    {"suzuki", "スズキ", 3, 150, 186, kCarangiform, Habit::Cruiser, 98, 124, 2.0, 1.45, 0.22, 0.38,
     0.18, 0.62, 0.42, 0.94, 0.28, 0.68, 0.40, 3.4, 1.20, 0.85, 0.65, 0.80, {3, 0, 0, 0, 0, 0}},
    {"benizake", "ベニザケ", 4, 114, 138, kCarangiform, Habit::Cruiser, 78, 102, 2.1, 1.85, 0.19, 0.42,
     0.16, 0.64, 0.36, 0.94, 0.27, 0.66, 0.45, 3.6, 1.20, 0.72, 0.50, 0.85, {2, 2, 0, 0, 0, 0}},
    {"sake", "シロザケ", 5, 122, 148, kCarangiform, Habit::Cruiser, 72, 96, 2.0, 1.75, 0.21, 0.40,
     0.20, 0.70, 0.36, 0.94, 0.27, 0.68, 0.42, 3.6, 1.20, 0.70, 0.48, 0.80, {3, 2, 0, 0, 0, 0}},
    {"sakuramasu", "サクラマス", 4, 108, 130, kCarangiform, Habit::Cruiser, 68, 90, 2.2, 1.95, 0.18, 0.46,
     0.22, 0.72, 0.36, 0.95, 0.26, 0.65, 0.48, 3.0, 1.25, 0.42, 0.34, 1.00, {2, 2, 0, 0, 0, 0}},
    {"nekozame", "ネコザメ", 3, 110, 134, kCarangiform, Habit::Bottom, 22, 34, 1.7, 1.15, 0.34, 0.28,
     0.78, 0.98, 0.76, 0.95, 0.26, 0.54, 0.35, 0.0, 1.15, 0.0, 0.0, 0.65, {1, 1, 1, 0, 0, 0}},
    {"kasago", "カサゴ", 5, 64, 78, kCarangiform, Habit::Bottom, 12, 19, 2.6, 1.50, 0.26, 0.40,
     0.86, 1.00, 0.80, 0.97, 0.42, 0.40, 0.70, 0.0, 1.20, 0.0, 0.0, 0.50, {2, 2, 1, 0, 0, 0}},
    {"karei", "マコガレイ", 3, 88, 112, kFlatfish, Habit::Bottom, 24, 36, 2.2, 1.40, 0.28, 0.24,
     0.90, 1.00, 0.78, 0.96, 0.22, 0.54, 0.55, 0.0, 1.10, 0.0, 0.0, 0.80, {1, 1, 1, 0, 0, 0}, 0.0, 0.12},
    {"harisenbon", "ハリセンボン", 2, 54, 68, kCarangiform, Habit::Reef, 24, 38, 2.2, 2.40, 0.15, 0.42,
     0.36, 0.88, 0.42, 0.96, 0.46, 0.36, 0.30, 0.0, 1.20, 0.0, 0.0, 0.90, {1, 1, 0, 0, 0, 0}, 0.0, 1.20},
    {"iseebi", "イセエビ", 3, 78, 96, kBenthic, Habit::Crawler, 8, 14, 1.5, 1.10, 0.35, 0.08,
     0.82, 0.98, 0.85, 0.96, 0.34, 0.40, 0.0, 0.0, 1.00, 0.0, 0.0, 0.30, {1, 1, 1, 0, 0, 0}},
    {"crab", "イワガニ", 3, 44, 56, kBenthic, Habit::Crawler, 18, 25, 1.4, 1.80, 0.22, 0.06,
     0.80, 0.98, 0.85, 0.97, 0.42, 0.35, 0.0, 0.0, 0.95, 0.0, 0.0, 0.30, {1, 1, 1, 0, 0, 0}},
    {"starfish", "ヒトデ", 4, 46, 58, kBenthic, Habit::Crawler, 0.4, 0.7, 1.0, 0.18, 1.50, 0.04,
     0.82, 0.99, 0.86, 0.97, 0.36, 0.50, 0.0, 0.0, 0.80, 0.0, 0.0, 0.0, {2, 1, 1, 0, 0, 0}},
    like(kBuri, 4, 170, 200, {4}), like(kAji, 14, 58, 70, {14}), like(kHaze, 3, 40, 50, {1, 1, 1}),
}};

constexpr std::array<Species, 10> kTrenchSpecies{{
    {"anglerfish", "チョウチンアンコウ", 5, 118, 154, kCarangiform, Habit::Lair, 26, 36, 1.7, 0.85, 0.48, 0.36,
     0.46, 0.88, 0.46, 0.94, 0.56, 0.52, 0.45, 0.0, 0.95, 0.0, 0.0, 0.65, {2, 2, 1, 0, 0, 0}},
    {"hotaruika", "深海発光イカ", 26, 36, 46, kCephalopod, Habit::Cruiser, 42, 60, 1.8, 1.80, 0.24, 0.42,
     0.18, 0.78, 0.36, 0.94, 0.28, 0.58, 0.0, 4.2, 1.20, 0.85, 0.80, 0.40, {14, 12, 0, 0, 0, 0}},
    {"comb_jelly", "シンカイクシクラゲ", 8, 68, 96, kMedusa, Habit::Medusa, 12, 19, 1.0, 0.20, 1.15, 0.10,
     0.14, 0.74, 0.42, 0.95, 0.72, 0.48, 0.0, 0.0, 1.05, 0.0, 0.0, 0.0, {3, 3, 2, 0, 0, 0}},
    {"crystal_jelly", "オワンクラゲ", 6, 86, 122, kMedusa, Habit::Medusa, 14, 22, 1.0, 0.22, 1.10, 0.10,
     0.14, 0.68, 0.38, 0.94, 0.65, 0.50, 0.0, 0.0, 1.10, 0.0, 0.0, 0.0, {2, 2, 2, 0, 0, 0}},
    {"sawshark", "ノコギリザメ", 4, 138, 168, kCarangiform, Habit::Bottom, 34, 48, 1.8, 1.10, 0.36, 0.30,
     0.68, 0.92, 0.70, 0.94, 0.22, 0.58, 0.30, 0.0, 1.15, 0.0, 0.0, 0.70, {2, 2, 0, 0, 0, 0}},
    {"anago", "シンカイアナゴ", 5, 110, 138, kAnguilliform, Habit::Bottom, 26, 38, 1.9, 1.55, 0.25, 0.28,
     0.78, 0.98, 0.76, 0.95, 0.12, 0.38, 0.20, 2.8, 1.10, 0.30, 0.35, 0.75, {2, 2, 1, 0, 0, 0}},
    {"ammonite", "深海オウムガイ類", 5, 74, 94, kCephalopod, Habit::Drifter, 11, 17, 1.0, 0.55, 0.90, 0.10,
     0.38, 0.90, 0.36, 0.94, 0.62, 0.40, 0.0, 0.0, 1.20, 0.0, 0.0, 0.0, {2, 2, 1, 0, 0, 0}},
    {"crab", "ユノハナガニ（熱水蟹）", 6, 44, 56, kBenthic, Habit::Crawler, 18, 25, 1.4, 1.80, 0.22, 0.06,
     0.80, 0.98, 0.85, 0.97, 0.42, 0.35, 0.0, 0.0, 0.95, 0.0, 0.0, 0.30, {2, 2, 2, 0, 0, 0}},
    {"cleaner_shrimp", "熱水噴出孔エビ", 6, 38, 48, kBenthic, Habit::Crawler, 5, 10, 1.4, 1.40, 0.28, 0.08,
     0.72, 0.96, 0.85, 0.97, 0.34, 0.36, 0.0, 0.0, 0.90, 0.0, 0.0, 0.25, {2, 2, 2, 0, 0, 0}},
    {"starfish", "深海ヒトデ", 4, 46, 58, kBenthic, Habit::Crawler, 0.4, 0.7, 1.0, 0.18, 1.50, 0.04,
     0.82, 0.99, 0.86, 0.97, 0.36, 0.50, 0.0, 0.0, 0.80, 0.0, 0.0, 0.0, {2, 1, 1, 0, 0, 0}},
}};

template <size_t N>
constexpr const Species& of(const std::array<Species, N>& table, std::string_view key) {
  for (const auto& sp : table) if (sp.key == key) return sp;
  return table[N];  // not a constant expression: a misspelt key does not compile
}
constexpr const Species& fromIso(std::string_view key) { return of(kIsoSpecies, key); }
constexpr const Species& fromReef(std::string_view key) { return of(kReefSpecies, key); }
constexpr const Species& fromSea(std::string_view key) { return of(kOceanSpecies, key); }

// An offshore reef in the Kuroshio, about 9 m to a monitor.
constexpr std::array<Species, 15> kOkiaiSpecies{{
    like(kBuri, 6, 155, 185, {3, 3}), like(kKanpachi, 6, 160, 195, {3, 3}), like(fromIso("hiramasa"), 6, 170, 205, {6}),
    like(kBluefin, 3, 290, 340, {3}), like(fromIso("kue"), 2, 215, 255, {1, 1}), like(fromIso("ishidai"), 6, 88, 108, {3, 3}),
    like(fromIso("ishigakidai"), 5, 88, 108, {3, 2}), like(fromIso("gure"), 12, 74, 92, {12}), like(fromIso("suzuki"), 5, 145, 178, {3, 2}),
    like(kAji, 28, 52, 64, {14, 14}), like(fromIso("sardine"), 36, 38, 46, {36}), like(fromIso("utsubo"), 2, 116, 142, {1, 1}),
    like(fromIso("iseebi"), 3, 74, 92, {1, 1, 1}), like(fromIso("kasago"), 3, 64, 78, {1, 1, 1}), like(kHaze, 4, 40, 50, {1, 1, 1, 1}),
}};
constexpr std::array<Species, 8> kAntarcticSpecies{{
    like(kPenguin, 14, 100, 118, {6, 5, 3}), like(fromSea("orca"), 4, 440, 510, {4}), like(fromSea("blue_whale"), 1, 1436, 1524, {1}),
    like(kHumpback, 2, 800, 880, {1, 1}), like(of(kArcticSpecies, "seal"), 6, 138, 166, {3, 3}, "ウェッデルアザラシ"),
    like(of(kArcticSpecies, "sardine"), 40, 36, 44, {40}, "南極の小魚群"),
    like(of(kNightSpecies, "crystal_jelly"), 6, 88, 124, {2, 2, 2}), like(of(kNightSpecies, "comb_jelly"), 6, 64, 92, {2, 2, 2}),
}};
// The great aquariums, about 14 m to a monitor.
constexpr std::array<Species, 10> kChuraumiSpecies{{
    like(kGrandShark, 2, 540, 600, {1, 1}), like(fromReef("manta"), 5, 330, 400, {2, 2, 1}), like(kEagleRay, 7, 165, 200, {4, 3}),
    like(kBluefin, 8, 195, 235, {8}), like(kKanpachi, 6, 120, 145, {6}), like(fromReef("silver_jack"), 18, 80, 98, {18}),
    like(fromReef("emperor_angel"), 6, 58, 72, {2, 2, 1, 1}), like(fromReef("blue_tang"), 10, 48, 60, {6, 4}),
    like(kNapoleon, 3, 175, 210, {1, 1, 1}), like(fromReef("sea_turtle"), 3, 130, 158, {1, 1, 1}),
}};
constexpr std::array<Species, 8> kHakkeijimaSpecies{{
    like(fromIso("sardine"), 96, 38, 46, {96}), like(kBeluga, 4, 360, 420, {2, 2}), like(fromSea("dolphin"), 6, 235, 280, {6}),
    like(kEagleRay, 5, 165, 200, {3, 2}), like(fromReef("manta"), 2, 330, 400, {1, 1}), like(kPenguin, 8, 108, 128, {5, 3}),
    like(fromReef("silver_jack"), 10, 80, 98, {10}), like(fromReef("sea_turtle"), 2, 130, 158, {1, 1}),
}};
constexpr std::array<Species, 6> kKasaiSpecies{{
    like(kBluefin, 38, 205, 245, {20, 18}), like(kBuri, 10, 115, 140, {10}), like(kKanpachi, 8, 118, 145, {8}),
    like(kAji, 28, 46, 58, {28}), like(fromReef("hammerhead"), 3, 255, 300, {3}), like(kEagleRay, 4, 165, 200, {2, 2}),
}};
constexpr std::array<Species, 11> kKaiyukanSpecies{{
    like(kGrandShark, 2, 540, 600, {1, 1}), like(kMola, 4, 215, 255, {1, 1, 1, 1}), like(fromReef("manta"), 4, 330, 400, {2, 1, 1}),
    like(fromReef("hammerhead"), 5, 250, 295, {5}), like(kEagleRay, 6, 165, 200, {3, 3}), like(kBluefin, 8, 195, 235, {8}),
    like(kBuri, 8, 112, 136, {8}), like(kAji, 32, 46, 58, {16, 16}), like(kNapoleon, 2, 175, 210, {1, 1}),
    like(fromIso("iseebi"), 3, 66, 82, {1, 1, 1}), like(fromIso("kasago"), 3, 58, 70, {1, 1, 1}),
}};
constexpr std::array<Species, 9> kGeorgiaSpecies{{
    like(kGrandShark, 3, 520, 580, {1, 1, 1}), like(kBeluga, 5, 350, 410, {3, 2}), like(fromReef("manta"), 5, 330, 400, {2, 2, 1}),
    like(fromReef("hammerhead"), 5, 250, 295, {5}), like(kEagleRay, 6, 165, 200, {3, 3}), like(fromReef("silver_jack"), 16, 80, 98, {16}),
    like(kBluefin, 8, 195, 235, {8}), like(fromIso("kue"), 3, 175, 210, {1, 1, 1}, "ゴライアスグルーパー（クエ類）"),
    like(fromReef("sea_turtle"), 3, 130, 158, {1, 1, 1}),
}};
constexpr std::array<Species, 13> kAtlantisSpecies{{
    like(fromReef("manta"), 5, 340, 410, {2, 2, 1}), like(kEagleRay, 8, 165, 200, {4, 4}), like(kGrandShark, 1, 540, 600, {1}),
    like(fromReef("hammerhead"), 4, 240, 285, {4}), like(kNapoleon, 4, 175, 210, {1, 1, 1, 1}), like(fromIso("kue"), 3, 180, 215, {1, 1, 1}),
    like(fromReef("silver_jack"), 16, 80, 98, {16}), like(fromReef("emperor_angel"), 8, 58, 72, {2, 2, 2, 2}), like(fromReef("blue_tang"), 12, 48, 60, {6, 6}),
    like(fromReef("minokasago"), 4, 60, 76, {1, 1, 1, 1}), like(fromReef("harisenbon"), 3, 54, 68, {1, 1, 1}),
    like(fromReef("cleaner_shrimp"), 4, 36, 46, {2, 1, 1}), like(fromReef("starfish"), 4, 44, 58, {2, 1, 1}),
}};

// What a fish is called at this age: fish that change their names as they grow, and salmon in their two dresses.
std::string_view stageName(std::string_view key, std::string_view name, double age) {
  struct Stage { std::string_view key; double under; std::string_view name; };  // youngest first; "" keeps the plain name
  static constexpr std::array<Stage, 32> kStages{{
      {"ishidai", 0.28, "サンバソウ（イシダイ幼魚）"}, {"ishidai", 0.74, "イシダイ"}, {"ishidai", 9, "銀ワサ（老成イシダイ）"},
      {"ishigakidai", 0.74, "イシガキダイ"}, {"ishigakidai", 9, "クチジロ（老成イシガキダイ）"},
      {"kue", 0.30, "コアラ（クエ若魚）"}, {"kue", 0.78, "クエ"}, {"kue", 9, "大クエ（老成主）"},
      {"buri", 0.32, "イナダ"}, {"buri", 0.68, "ワラサ"}, {"buri", 9, "大ブリ"},
      {"kanpachi", 0.32, "シオ（カンパチ若魚）"}, {"kanpachi", 0.72, "カンパチ"}, {"kanpachi", 9, "大カンパチ"},
      {"suzuki", 0.30, "セイゴ"}, {"suzuki", 0.65, "フッコ"}, {"suzuki", 9, "スズキ（ランカー）"},
      {"chinu", 0.30, "カイズ"}, {"chinu", 0.75, "チヌ（クロダイ）"}, {"chinu", 9, "年無し（老成クロダイ）"},
      {"bluefin_tuna", 0.32, "メジマグロ"}, {"bluefin_tuna", 0.76, "クロマグロ"}, {"bluefin_tuna", 9, "大間級ホンマグロ"},
      {"sake", 0.40, "シロザケ（銀毛）"}, {"sake", 0.65, ""}, {"sake", 9, "シロザケ（婚姻色）"},
      {"benizake", 0.40, "ベニザケ（銀毛）"}, {"benizake", 0.65, ""}, {"benizake", 9, "ベニザケ（婚姻色）"},
      {"sakuramasu", 0.40, "サクラマス（銀毛）"}, {"sakuramasu", 0.65, ""}, {"sakuramasu", 9, "サクラマス（婚姻色）"},
  }};
  for (const auto& s : kStages) if (s.key == key && age < s.under) return s.name.empty() ? name : s.name;
  return name;
}

// The mermaid princess belongs to no habitat, shoal or food chain: she is a guest of whichever water is on show.
// Only name, build and gait are read from her entry; Mermaid (below) decides where she goes, and Habitat::maiden
// how large her 2.2 m are drawn there. Her speed belongs to a length of 400 units.
constexpr Species kPrincess{"mermaid", "人魚姫", 1, 400, 400, kMermaid, Habit::Cruiser, 94, 94, 1.0, 0.40, 0.85, 0.42,
                            0.10, 0.60, 0.86, 1.00, 0.31, 0.50, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, {1, 0, 0, 0, 0, 0}};

// What the angler of a habitat fishes with.
enum class Lure { None, Aoriika, DryFly, StreamerFly, LiveAji, Fukase, MetalJig, IshidaiRig };
constexpr std::array<std::string_view, 8> kLureNames{"", "aoriika", "dry_fly", "streamer_fly", "live_aji", "fukase", "metal_jig", "ishidai_rig"};

// Which fish of the sea fall for what. The rivers have weights of their own (Species::quarry).
struct Taste { Lure lure; std::string_view species; double like; };
constexpr auto kTastes = std::to_array<Taste>({
    {Lure::Aoriika, "kue", 1.0}, {Lure::Aoriika, "hiramasa", 0.35}, {Lure::Aoriika, "suzuki", 0.35}, {Lure::Aoriika, "hirame", 0.4},
    {Lure::Aoriika, "anglerfish", 1.0}, {Lure::Aoriika, "sawshark", 0.6}, {Lure::Aoriika, "utsubo", 0.2},
    {Lure::LiveAji, "hiramasa", 1.0}, {Lure::LiveAji, "buri", 0.9}, {Lure::LiveAji, "kanpachi", 1.0}, {Lure::LiveAji, "bluefin_tuna", 0.4},
    {Lure::LiveAji, "kue", 0.45}, {Lure::LiveAji, "suzuki", 0.8}, {Lure::LiveAji, "hirame", 0.9}, {Lure::LiveAji, "barramundi", 1.0},
    {Lure::LiveAji, "anglerfish", 0.3},
    {Lure::Fukase, "gure", 1.0}, {Lure::Fukase, "chinu", 0.8}, {Lure::Fukase, "ishidai", 0.15}, {Lure::Fukase, "bora", 0.2},
    {Lure::Fukase, "bera", 0.15}, {Lure::Fukase, "aji", 0.25}, {Lure::Fukase, "buri", 0.12}, {Lure::Fukase, "suzuki", 0.25},
    {Lure::Fukase, "sakuramasu", 0.4}, {Lure::Fukase, "benizake", 0.3}, {Lure::Fukase, "sake", 0.3}, {Lure::Fukase, "silver_jack", 0.7},
    {Lure::Fukase, "blue_tang", 0.6}, {Lure::Fukase, "emperor_angel", 0.4}, {Lure::Fukase, "moorish_idol", 0.4},
    {Lure::MetalJig, "buri", 1.0}, {Lure::MetalJig, "kanpachi", 0.9}, {Lure::MetalJig, "hiramasa", 0.9}, {Lure::MetalJig, "bluefin_tuna", 0.4},
    {Lure::MetalJig, "suzuki", 0.6}, {Lure::MetalJig, "sake", 0.5}, {Lure::MetalJig, "benizake", 0.4}, {Lure::MetalJig, "sakuramasu", 0.5},
    {Lure::MetalJig, "hirame", 0.6}, {Lure::MetalJig, "kasago", 0.4}, {Lure::MetalJig, "silver_jack", 1.0}, {Lure::MetalJig, "hammerhead", 0.12},
    {Lure::MetalJig, "kue", 0.2}, {Lure::MetalJig, "anglerfish", 0.8}, {Lure::MetalJig, "sawshark", 0.6}, {Lure::MetalJig, "anago", 0.4},
    {Lure::MetalJig, "aji", 0.1},
    {Lure::IshidaiRig, "ishidai", 1.0}, {Lure::IshidaiRig, "ishigakidai", 0.9}, {Lure::IshidaiRig, "kue", 0.12}, {Lure::IshidaiRig, "utsubo", 0.1},
    {Lure::IshidaiRig, "bera", 0.1}, {Lure::IshidaiRig, "nekozame", 0.15}, {Lure::IshidaiRig, "chinu", 0.2},
});
constexpr double liking(Lure lure, std::string_view species) {
  for (const auto& t : kTastes) if (t.lure == lure && t.species == species) return t.like;
  return 0;
}

// Where the hook sits. slip: how fast it works loose on a slack line; tear: how fast the tissue gives way under
// load; abrade: how fast teeth and gill plates wear the leader; pull: how much harder the fish is to turn.
enum class HookSpot { None, Kannuki, UpperJaw, Swallow, LipTip, LowerJaw, FoulDorsal, FoulTail };
constexpr std::array<std::string_view, 8> kHookNames{"", "kannuki", "upper_jaw", "swallow", "lip_tip", "lower_jaw", "foul_dorsal", "foul_tail"};
struct HookFeel { double slip, tear, abrade, pull, grip; };  // grip: hold right after the hookset
constexpr std::array<HookFeel, 8> kHookFeel{{
    {0, 0, 0, 1.00, 1.0},
    {0.22, 0.14, 0.25, 1.00, 0.97}, {0.48, 0.34, 0.30, 1.00, 0.88}, {0.15, 0.18, 2.55, 1.05, 0.95}, {1.70, 2.15, 0.20, 1.00, 0.74},
    {2.60, 2.85, 0.20, 1.00, 0.66}, {1.45, 1.75, 0.45, 1.65, 0.80}, {1.55, 1.85, 0.45, 1.80, 0.77},
}};
using HookOdds = std::array<double, 7>;  // in the order of HookSpot, from Kannuki on
constexpr HookOdds kHasty{0.10, 0.14, 0.00, 0.38, 0.28, 0.05, 0.05}, kTimely{0.44, 0.32, 0.05, 0.08, 0.05, 0.03, 0.03},
    kSlow{0.28, 0.22, 0.25, 0.10, 0.07, 0.04, 0.04}, kLate{0.20, 0.15, 0.45, 0.07, 0.05, 0.04, 0.04},
    kUnseen{0.36, 0.24, 0.11, 0.10, 0.08, 0.06, 0.05};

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
  std::span<const Lair> lairs{};
  bool raising = false;                   // its fish are kept, fed and grown
  bool abyss = false;                     // no bottom in sight
  bool primeval = false;                  // a mosasaur hunts at the surface
  bool mermaid = false;                   // the mermaid visits unless she is sent away
  double maiden = 285;                    // her length here
  const Ground* ground = nullptr;         // nullptr: bottomless
  std::array<Lure, 5> lures{};            // what can be fished with here, None-terminated; "lure" is the usual one
  bool tank = false;                      // behind glass: neither tide nor hunger moves its animals
  bool surf = false;                      // swell breaks white over the rocks (sarashi)
  bool wild = false;                      // predators chase the small fish
};
constexpr std::array<Habitat, 20> kHabitats{{
    {"genryu", kGenryuSpecies, kGenryuRocks, "keiryu", Lure::DryFly, {690, 605, 250}, {650, 580, 212}, 52, kGenryuLies, 30, 50, 10, {}, false, false, false, false, 290, &kGenryuGround,
     {Lure::DryFly, Lure::StreamerFly}},
    {"kushiro", kKushiroSpecies, kKushiroSnags, "shitsugen", Lure::StreamerFly, {640, 600, 250}, {600, 570, 215}, 40, kKushiroLies, 34, 54, 10, {}, false, false, false, false, 290, &kKushiroGround,
     {Lure::StreamerFly, Lure::DryFly}, false, false, true},
    {"mangrove", kMangroveSpecies, kMangroveRocks, "mangrove", Lure::StreamerFly, {565, 565, 110}, {560, 560, 105}, 0, {}, 36, 58, 12, kLairs, false, false, false, false, 280, &kMangroveGround,
     {Lure::StreamerFly, Lure::Fukase, Lure::LiveAji}, false, false, true},
    {"iso", kIsoSpecies, kIsoRocks, "coral", Lure::Aoriika, {560, 560, 95}, {}, 0, {}, 38, 62, 12, kLairs, false, false, false, false, 280, &kIsoGround,
     {Lure::Aoriika, Lure::Fukase, Lure::IshidaiRig, Lure::LiveAji, Lure::MetalJig}, false, true, true},
    {"reef", kReefSpecies, kCoralReefs, "churaumi", Lure::None, {560, 560, 95}, {}, 0, {}, 0, 0, 0, kLairs, false, false, false, true, 285, &kCoralGround,
     {Lure::Fukase, Lure::MetalJig}},
    {"amazon", kAmazonSpecies, kAmazonWood, "churaumi", Lure::None, {590, 590, 200}, {}, 0, {}, 0, 0, 0, kAmazonLairs, true, false, false, false, 290, &kAmazonGround, {}, true},
    {"ocean", kOceanSpecies, {}, "whale", Lure::None, {575, 575, 130}, {}, 0, {}, 0, 0, 0, {}, false, true, false, true, 175, nullptr, {}, false, false, true},
    {"cretaceous", kCretaceousSpecies, kCretaceousRocks, "primeval", Lure::None, {570, 570, 110}, {}, 0, {}, 0, 0, 0, {}, false, false, true, false, 175, &kCretaceousGround},
    {"night", kNightSpecies, kNightRocks, "ambient", Lure::LiveAji, {560, 560, 95}, {}, 0, {}, 0, 0, 0, kLairs, false, false, false, true, 275, &kNightGround,
     {Lure::LiveAji, Lure::MetalJig, Lure::Aoriika}, false, false, true},
    {"trench", kTrenchSpecies, kTrenchRocks, "trench", Lure::None, {575, 575, 110}, {}, 0, {}, 0, 0, 0, kLairs, false, false, false, false, 250, &kTrenchGround,
     {Lure::MetalJig, Lure::Aoriika}},
    {"kelp", kKelpSpecies, kKelpRocks, "kelp", Lure::MetalJig, {585, 585, 225}, {}, 0, {}, 0, 0, 0, kLairs, false, false, false, true, 265, &kKelpGround,
     {Lure::MetalJig, Lure::LiveAji, Lure::Fukase}, false, true, true},
    {"okiai", kOkiaiSpecies, kOkiaiRocks, "coral", Lure::LiveAji, {560, 560, 95}, {}, 0, {}, 34, 56, 10, kLairs, false, false, false, false, 250, &kOkiaiGround,
     {Lure::LiveAji, Lure::MetalJig, Lure::Fukase, Lure::Aoriika, Lure::IshidaiRig}, false, true, true},
    {"arctic", kArcticSpecies, kArcticRocks, "arctic", Lure::None, {560, 560, 120}, {}, 0, {}, 0, 0, 0, {}, false, false, false, false, 210, &kArcticGround, {}, false, false, true},
    {"antarctic", kAntarcticSpecies, kAntarcticIce, "antarctic", Lure::None, {560, 560, 120}, {}, 0, {}, 0, 0, 0, {}, false, false, false, false, 200, &kAntarcticGround, {}, false, false, true},
    {"churaumi", kChuraumiSpecies, kChuraumiRocks, "churaumi", Lure::None, {560, 560, 95}, {}, 0, {}, 0, 0, 0, {}, false, false, false, true, 220, &kChuraumiGround, {}, true},
    {"hakkeijima", kHakkeijimaSpecies, kHakkeijimaRocks, "aquarium", Lure::None, {560, 560, 95}, {}, 0, {}, 0, 0, 0, {}, false, false, false, false, 220, &kHakkeijimaGround, {}, true},
    {"kasai", kKasaiSpecies, kKasaiRocks, "aquarium", Lure::None, {560, 560, 95}, {}, 0, {}, 0, 0, 0, {}, false, false, false, false, 220, &kKasaiGround, {}, true},
    {"kaiyukan", kKaiyukanSpecies, kKaiyukanRocks, "aquarium", Lure::None, {560, 560, 95}, {}, 0, {}, 0, 0, 0, {}, false, false, false, false, 220, &kKaiyukanGround, {}, true},
    {"georgia", kGeorgiaSpecies, kGeorgiaRocks, "aquarium", Lure::None, {560, 560, 95}, {}, 0, {}, 0, 0, 0, {}, false, false, false, true, 200, &kGeorgiaGround, {}, true},
    {"atlantis", kAtlantisSpecies, kAtlantisRuins, "aquarium", Lure::None, {560, 560, 95}, {}, 0, {}, 0, 0, 0, {}, false, false, false, true, 255, &kAtlantisGround, {}, true},
}};

// ---------------------------------------------------------------------------------------------
// The fishing game: what a player can catch where, how it fights and how big it gets
// ---------------------------------------------------------------------------------------------
struct Quarry {
  std::string_view habitat, species;
  double eager;              // how readily it takes the lure, relative to the others
  double grit;               // 0 comes in easily .. 1 a brute
  double cmLo, cmHi;
  double stout;              // kg = stout * cm^3 / 100000
};
// Turtles, mantas and the giant reptiles are never fished for.
constexpr std::array<Quarry, 83> kQuarry{{
    {"genryu", "iwana", 1.00, 0.34, 16, 48, 1.00},
    {"genryu", "yamame", 1.00, 0.24, 14, 38, 1.10},
    {"genryu", "rainbow_trout", 0.75, 0.50, 24, 68, 1.15},
    {"genryu", "sakuramasu", 0.85, 0.56, 28, 66, 1.12},
    {"genryu", "kawamasu", 0.95, 0.36, 18, 46, 1.10},
    {"genryu", "brown_trout", 0.88, 0.52, 24, 64, 1.15},
    {"genryu", "unagi", 0.72, 0.48, 38, 92, 0.22},
    {"kushiro", "itou", 0.80, 0.92, 62, 135, 0.95},
    {"kushiro", "amemasu", 1.00, 0.46, 26, 78, 0.95},
    {"kushiro", "rainbow_trout", 0.90, 0.52, 24, 68, 1.15},
    {"kushiro", "yamame", 0.90, 0.24, 14, 38, 1.10},
    {"kushiro", "benizake", 0.90, 0.64, 42, 74, 1.15},
    {"kushiro", "sake", 0.88, 0.68, 48, 86, 1.12},
    {"kushiro", "sakuramasu", 0.88, 0.58, 32, 70, 1.12},
    {"kushiro", "brown_trout", 0.88, 0.56, 28, 72, 1.15},
    {"kushiro", "unagi", 0.72, 0.50, 42, 98, 0.22},
    {"iso", "kue", 0.85, 1.00, 58, 142, 1.75},
    {"iso", "hiramasa", 0.80, 0.88, 60, 138, 1.20},
    {"iso", "ishidai", 0.95, 0.60, 28, 72, 2.10},
    {"iso", "ishigakidai", 0.95, 0.62, 26, 78, 2.30},
    {"iso", "gure", 0.90, 0.42, 22, 60, 2.00},
    {"iso", "kasago", 1.00, 0.20, 13, 36, 1.90},
    {"iso", "suzuki", 0.92, 0.72, 42, 96, 1.00},
    {"iso", "chinu", 0.92, 0.56, 26, 58, 1.85},
    {"iso", "hirame", 0.88, 0.68, 36, 92, 1.12},
    {"iso", "karei", 0.90, 0.36, 22, 50, 1.32},
    {"iso", "kisu", 1.00, 0.18, 14, 32, 0.90},
    {"iso", "bera", 1.05, 0.18, 13, 28, 1.25},
    {"iso", "bora", 0.78, 0.58, 32, 76, 1.15},
    {"iso", "utsubo", 0.82, 0.74, 55, 128, 0.28},
    {"iso", "anago", 0.88, 0.42, 36, 90, 0.20},
    {"iso", "nekozame", 0.76, 0.66, 52, 118, 0.78},
    {"iso", "minokasago", 0.86, 0.28, 18, 38, 1.75},
    {"reef", "silver_jack", 0.90, 0.70, 34, 98, 1.45},
    {"reef", "emperor_angel", 1.00, 0.40, 18, 42, 3.20},
    {"reef", "blue_tang", 1.00, 0.28, 14, 31, 2.90},
    {"reef", "moorish_idol", 1.00, 0.22, 12, 24, 3.20},
    {"reef", "harisenbon", 0.92, 0.30, 16, 36, 2.80},
    {"reef", "minokasago", 0.88, 0.28, 18, 38, 1.75},
    {"reef", "utsubo", 0.82, 0.72, 52, 124, 0.28},
    {"reef", "hammerhead", 0.74, 0.96, 135, 280, 0.58},
    {"cretaceous", "xiphactinus", 0.85, 1.00, 320, 580, 0.45},
    {"cretaceous", "ichthyosaurus", 0.90, 0.82, 160, 340, 0.75},
    {"cretaceous", "ammonite", 0.50, 0.50, 45, 180, 4.00},
    {"night", "suzuki", 0.95, 0.74, 45, 98, 1.00},
    {"night", "hirame", 0.90, 0.70, 38, 94, 1.12},
    {"night", "anglerfish", 0.78, 0.64, 38, 86, 2.20},
    {"mangrove", "barramundi", 0.88, 0.86, 48, 128, 1.18},
    {"mangrove", "suzuki", 0.95, 0.68, 42, 94, 0.98},
    {"mangrove", "chinu", 1.00, 0.56, 26, 56, 1.45},
    {"mangrove", "bora", 0.85, 0.48, 30, 65, 1.08},
    {"mangrove", "unagi", 0.72, 0.52, 42, 105, 0.24},
    {"kelp", "suzuki", 0.95, 0.68, 44, 96, 0.98},
    {"kelp", "sake", 0.90, 0.66, 52, 88, 1.12},
    {"kelp", "benizake", 0.90, 0.64, 44, 74, 1.15},
    {"kelp", "sakuramasu", 0.88, 0.58, 36, 68, 1.12},
    {"kelp", "kasago", 1.00, 0.30, 16, 34, 1.55},
    {"kelp", "karei", 0.85, 0.36, 22, 48, 1.35},
    {"kelp", "nekozame", 0.65, 0.72, 55, 115, 0.85},
    {"trench", "anglerfish", 0.85, 0.62, 32, 88, 1.95},
    {"trench", "sawshark", 0.80, 0.76, 75, 148, 0.58},
    {"trench", "anago", 0.95, 0.46, 45, 108, 0.22},
    {"iso", "buri", 0.85, 0.80, 38, 112, 1.25},
    {"iso", "kanpachi", 0.82, 0.88, 34, 128, 1.40},
    {"iso", "aji", 1.00, 0.16, 14, 42, 1.10},
    {"iso", "haze", 0.70, 0.05, 6, 13, 1.10},
    {"kelp", "buri", 0.85, 0.80, 38, 108, 1.25},
    {"kelp", "aji", 1.00, 0.16, 14, 40, 1.10},
    {"okiai", "buri", 0.95, 0.80, 38, 118, 1.25},
    {"okiai", "kanpachi", 0.92, 0.90, 34, 142, 1.40},
    {"okiai", "hiramasa", 0.90, 0.92, 60, 148, 1.20},
    {"okiai", "bluefin_tuna", 0.55, 1.00, 78, 265, 1.75},
    {"okiai", "kue", 0.72, 1.00, 45, 146, 1.75},
    {"okiai", "ishidai", 0.92, 0.62, 18, 76, 2.10},
    {"okiai", "ishigakidai", 0.92, 0.66, 24, 84, 2.30},
    {"okiai", "gure", 0.95, 0.44, 22, 63, 2.00},
    {"okiai", "suzuki", 0.90, 0.72, 28, 102, 1.00},
    {"okiai", "aji", 0.90, 0.16, 14, 44, 1.10},
    {"okiai", "kasago", 0.95, 0.20, 13, 36, 1.90},
    {"okiai", "utsubo", 0.70, 0.74, 55, 128, 0.28},
    {"okiai", "haze", 0.60, 0.05, 6, 13, 1.10},
    {"kelp", "haze", 0.70, 0.05, 6, 13, 1.10},
    {"reef", "haze", 0.60, 0.05, 6, 12, 1.10},
}};
constexpr std::array<std::string_view, 5> kRanks{"C", "B", "A", "S", "SSS"};
constexpr double kBiteWindow = 1.5;          // seconds to set the hook
constexpr double kSnapAfter = 0.45;          // seconds at full tension until the line parts
constexpr double kSlipAfter = 3.5;           // seconds on a slack line until the hook falls out

struct Game {
  enum class St { Idle, Casting, Waiting, Bite, Fighting, Landed, BrokeOff, HookOut, Escaped, Miss };
  bool on = false;
  int screen = 2;            // the monitor the player looks at
  St st = St::Idle;
  double age = 0;            // seconds in this state
  double hx = 0, hy = 0;     // where the lure was sent: x from the left edge of the screen, world y
  double sink = 0;           // height of the water surface above it
  double biteAt = 0;         // seconds after the cast when the fish takes
  double sinceCast = 0;
  double bite = 0;           // seconds left to set the hook
  double tension = 0, progress = 0, stamina = 1, drag = 0.55;
  bool reeling = false, running = false;
  double runTimer = 0, splashTimer = 0;
  double taut = 0, slack = 0;  // seconds without a break at full tension, or on a slack line
  int side = 1;              // where the fish pulls to
  double strikeY = 0;
  int spooked = -1;          // fish that has just got away, and for how long it bolts
  double spook = 0;
  double unattended = 0;     // seconds since the player last did anything
  // The fish on the hook.
  const Quarry* quarry = nullptr;
  std::string_view name;
  double cm = 0, kg = 0;
  int rank = 0;
  bool record = false;
  // Where the hook sits, how much of its hold is left, how worn the leader is, and how it ended.
  HookSpot hook = HookSpot::None;
  int hside = 1;
  double hold = 1, wear = 0;
  std::string_view why;

  bool ended() const { return st == St::Landed || st == St::BrokeOff || st == St::HookOut || st == St::Escaped || st == St::Miss; }
};
constexpr std::array<std::string_view, 10> kGameNames{
    "IDLE", "CASTING", "WAITING", "BITE", "FIGHTING", "LANDED", "BROKE_OFF", "HOOK_OUT", "ESCAPED", "MISS"};
// A shared aquarium goes back to its own angler when the player has walked away; an app is never shared.
#ifdef AQUARIUM_EMBEDDED
constexpr double kUnattended = 1e18;
#else
constexpr double kUnattended = 900;
#endif

// Every catch, remembered on disk next to the raised tank.
struct CatchLog {
  struct Best { std::string_view species, name; int count = 0; double cm = 0, kg = 0; int rank = 0; };
  struct Catch { std::string_view species, name; double cm = 0, kg = 0; int rank = 0; bool record = false; double at = 0; };
  static constexpr size_t kKept = 50, kShown = 10;
  std::vector<Best> best;    // in the order of the first catch
  std::deque<Catch> recent;  // newest first
  long long total = 0;

  const Best* find(std::string_view species) const {
    const auto it = std::find_if(best.begin(), best.end(), [&](const Best& b) { return b.species == species; });
    return it == best.end() ? nullptr : &*it;
  }
  bool beats(std::string_view species, double cm) const {
    const Best* b = find(species);
    return !b || cm > b->cm;
  }
  // common: the name of the species, whatever this one was called at its age.
  void add(const Catch& c, std::string_view common) {
    auto it = std::find_if(best.begin(), best.end(), [&](const Best& b) { return b.species == c.species; });
    if (it == best.end()) it = best.insert(best.end(), Best{c.species, common});
    ++it->count;
    it->cm = std::max(it->cm, c.cm);
    it->kg = std::max(it->kg, c.kg);
    it->rank = std::max(it->rank, c.rank);
    ++total;
    recent.push_front(c);
    if (recent.size() > kKept) recent.pop_back();
  }
};

// ---------------------------------------------------------------------------------------------
// Raising: water chemistry, equipment and the growth of the fish in the planted tank
// ---------------------------------------------------------------------------------------------
enum class Food { Pellet = 0, Krill = 1, LiveFish = 2, Squid = 3 };
constexpr std::array<std::string_view, 4> kFoods{"pellet", "krill", "live_fish", "squid"};
struct Diet {
  int count;         // pieces per helping
  double fill;       // hunger points in one piece
  double growth;     // share of the remaining growth in one piece
  double waste;      // nitrite one helping leaves behind, ppm
};
constexpr std::array<Diet, 4> kDiets{{{18, 4.0, 0.0010, 0.014}, {24, 3.0, 0.0008, 0.018}, {6, 15.0, 0.0045, 0.026}, {8, 9.0, 0.0028, 0.034}}};

struct Breed {
  double minCm, maxCm;
  std::array<double, 4> taste;  // liking for each food; 0 = will not touch it
};
constexpr std::array<Breed, 5> kBreeds{{  // in the order of kAmazonSpecies
    {24.0, 72.0, {0.7, 1.2, 1.5, 0.8}},
    {55.0, 195.0, {0.9, 0.7, 1.5, 1.1}},
    {11.0, 28.0, {0.6, 0.8, 1.6, 1.5}},
    {22.0, 96.0, {0.8, 0.9, 1.5, 1.1}},
    {4.5, 14.5, {0.7, 1.5, 0.0, 1.2}},
}};
// One record per fish; the piranhas are looked after as a school.
struct Keep { int sp; const char* name; int count; };
constexpr std::array<Keep, 10> kKeeps{{
    {kArowana, "紅龍アロワナ #1", 1}, {kArowana, "紅龍アロワナ #2", 1}, {kPirarucu, "ピラルク", 1},
    {kBarramundi, "バラマンディ #1", 1}, {kBarramundi, "バラマンディ #2", 1},
    {kPuffer, "ミドリフグ #1", 1}, {kPuffer, "ミドリフグ #2", 1}, {kPuffer, "ミドリフグ #3", 1}, {kPuffer, "ミドリフグ #4", 1},
    {kPiranha, "ピラニア群", 9},
}};

struct Raised { double cm = 0, hunger = 78, health = 96, bond = 10; };

struct Tank {
  static constexpr double kDay = 360.0;       // real seconds per day in the tank
  static constexpr double kSurge = 4.0;       // seconds a water change is visible
  double temp = 26.5, heater = 26.5, ph = 6.85, no2 = 0.05, o2 = 95, filter = 100, clarity = 98;
  double haze = 0;                            // fine matter afloat, 0 .. 1
  bool aeration = true;
  double days = 0, surge = 0;
  Food food = Food::Pellet;
  std::array<Raised, kKeeps.size()> fish{};

  Tank() {
    for (size_t i = 0; i < fish.size(); ++i) {
      const Breed& b = kBreeds[static_cast<size_t>(kKeeps[i].sp)];
      fish[i].cm = lerp(b.minCm, b.maxCm, 0.02 * static_cast<double>(i % 4));  // litter mates are never quite equal
    }
    clarity = clearness();
  }

  // Suspended waste scatters light; a clogged filter leaves it in the water.
  double clearness() const {
    return clampd(100.0 - 64.0 * std::pow(clampd(no2 / 2.0, 0, 1), 0.72) - 30.0 * std::pow(haze, 1.2), 4, 100);
  }
  // 0 perfect water .. 1 and beyond: the fish suffer.
  double stress() const {
    return smooth(0.45, 1.8, no2) + 0.8 * smooth(0.35, 1.0, std::max(6.6 - ph, ph - 7.0)) + 0.9 * smooth(72, 48, o2) +
           0.6 * smooth(1.8, 4.5, std::abs(temp - 26.5));
  }
  std::string_view warning() const {
    if (filter < 35) return "濾過点検";
    const bool weak = std::any_of(fish.begin(), fish.end(), [](const Raised& r) { return r.health < 25; });
    return no2 > 0.6 || ph < 6.25 || weak ? "水換え推奨" : "";
  }

  void step(double dt) {
    days += dt / kDay;
    surge = std::max(0.0, surge - dt);
    temp += (heater - temp) * ease(dt, 90);
    filter = std::max(0.0, filter - dt * 100.0 / 86400.0);
    const double lost = 1.0 - filter / 100.0;  // what the filter no longer holds back
    haze += (lost - haze) * ease(dt, lost < haze ? 7 : 2400);
    // Waste comes with the fish and goes through the bacteria of the filter.
    double mass = 0;
    for (size_t i = 0; i < fish.size(); ++i) mass += share(i);
    const double load = 0.6 + mass / static_cast<double>(fish.size());
    no2 += (3.0e-5 * load - no2 * 4.5e-4 * std::pow(filter / 100.0, 1.5)) * dt;
    ph -= 5.0e-6 * load * clampd((ph - 5.7) / 0.8, 0, 1) * dt;
    const double air = aeration ? 97.0 - 0.05 * (100.0 - filter) - 0.8 * std::max(0.0, temp - 27.0) : 50.0;
    o2 += (air - o2) * ease(dt, aeration ? 45 : 900);
    clarity += (clearness() - clarity) * ease(dt, surge > 0 ? 1.6 : 3.0);

    const double bad = stress();
    for (size_t i = 0; i < fish.size(); ++i) {
      Raised& r = fish[i];
      const Breed& b = kBreeds[static_cast<size_t>(kKeeps[i].sp)];
      r.hunger -= dt * 100.0 / 57600.0;
      const double want = 100.0 - 62.0 * std::min(1.4, bad) - 45.0 * smooth(25, 0, r.hunger);
      r.health += (std::max(8.0, want) - r.health) * ease(dt, want > r.health ? 420 : 1800);
      r.bond -= dt * 100.0 / (86400.0 * 20);
      // Well fed fish in good water grow: fast at first, ever slower toward their full length.
      const double vigour = smooth(20, 70, r.hunger) * smooth(30, 80, r.health) * clampd(1.0 + (temp - 26.5) * 0.05, 0.8, 1.15);
      r.cm += (b.maxCm - r.cm) * vigour * dt / (kDay * 250.0);
    }
    settle();
  }

  // A helping reaches everyone a little; the rest is up to whoever gets to it first.
  void serve(Food f) {
    food = f;
    const auto k = static_cast<size_t>(f);
    no2 += kDiets[k].waste;
    for (size_t i = 0; i < fish.size(); ++i) nourish(i, f, 1.0, 1.4);
    settle();
  }
  void nourish(size_t i, Food f, double pieces, double bond) {
    const Breed& b = kBreeds[static_cast<size_t>(kKeeps[i].sp)];
    const auto k = static_cast<size_t>(f);
    const double amount = pieces * b.taste[k] / std::sqrt(static_cast<double>(kKeeps[i].count));
    Raised& r = fish[i];
    r.hunger += kDiets[k].fill * amount;
    r.cm += (b.maxCm - r.cm) * kDiets[k].growth * amount;
    r.bond += bond * b.taste[k] * (1.0 - 0.6 * r.bond / 100.0);
    settle();
  }
  void changeWater() {
    no2 *= 0.60;
    ph += (6.8 - ph) * 0.5;
    o2 += (96 - o2) * 0.35;
    haze *= 0.35;
    filter = std::min(100.0, filter + 6);
    clarity += (clearness() - clarity) * 0.35;  // the rest clears before the viewer's eyes
    surge = kSurge;
    for (auto& r : fish) r.health += 5;
    settle();
  }
  void cleanFilter() {
    filter = 100;
    o2 += 5;
    clarity += (clearness() - clarity) * 0.35;
    settle();
  }

  void settle() {
    heater = clampd(heater, 22, 30);
    temp = clampd(temp, 18, 32);
    ph = clampd(ph, 5.8, 8.0);
    no2 = clampd(no2, 0, 2);
    o2 = clampd(o2, 45, 100);
    filter = clampd(filter, 0, 100);
    clarity = clampd(clarity, 0, 100);
    for (size_t i = 0; i < fish.size(); ++i) {
      const Breed& b = kBreeds[static_cast<size_t>(kKeeps[i].sp)];
      Raised& r = fish[i];
      r.cm = clampd(r.cm, b.minCm, b.maxCm);
      r.hunger = clampd(r.hunger, 0, 100);
      r.health = clampd(r.health, 5, 100);  // neglected fish turn sluggish, they never die
      r.bond = clampd(r.bond, 0, 100);
    }
  }

  // Growth so far, 0 juvenile .. 1 trophy.
  double share(size_t i) const {
    const Breed& b = kBreeds[static_cast<size_t>(kKeeps[i].sp)];
    return (fish[i].cm - b.minCm) / (b.maxCm - b.minCm);
  }
  std::string_view stage(size_t i) const {
    const double k = share(i);
    return k < 0.20 ? "幼魚" : k < 0.50 ? "若魚" : k < 0.86 ? "成魚" : "巨魚";
  }
  double units(size_t i) const {  // drawn body length, world units
    const Species& sp = kAmazonSpecies[static_cast<size_t>(kKeeps[i].sp)];
    return lerp(sp.szLo, sp.szHi, share(i));
  }
};

struct Fish {
  int id = 0, sp = 0, group = 0;
  double size = 100;
  Vec3 pos;                  // x, y world units; z = normalized depth (0.22 far .. 1.02 near)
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
  int keep = -1;             // record in Tank::fish
  double build = 1;          // own size relative to its record
  double vigor = 1;          // < 1: weakened by neglect
  double puff = 0, puffFrom = 0, puffAge = -1;  // pufferfish: 0 slim .. 1 ball; seconds since the fright
  double wary = 0;           // no lure fools it before this time (fishing game)
  double breath = 0;         // pirarucu: seconds until it needs air
  int airing = 0;            // 1 on its way up, 2 sinking back
  double airAge = 0;
  int anchorScreen = 0;      // crawler / flatfish home screen
  int anchorIdx = 0;         // index into habitat_->reefs
  double anchorU = 0;        // normalized ledge offset along the rock [-0.75, 0.75]
  double crawlDir = 1;       // +1 right, -1 left
  double gaitTimer = 0;      // seconds left in current rest/burst or sand-glide phase
  bool gaitMoving = false;   // resting vs moving state
  double maturity = 0.8;     // 0 fry .. 1 old giant of its kind
  double puffCooldown = 0;   // seconds until a puffer can take fright again
  double jaw = 0, jawAge = -1;  // 0 shut .. 1 agape; seconds since it began to snap at its prey
  // Perching fish (sculpin, goby, rockfish): seconds left on this stone, or the hop to the next one.
  double restLeft = 0, hopAge = -1, hopDur = 0.55, hopX0 = 0, hopX1 = 0, hopY0 = 0;
  double hopY1 = 0, hopArc = 28;
};

// A predator singles out a small fish, runs it down and snaps; the others burst apart. Nobody is ever lost.
struct Chase {
  static constexpr double kSnap = 0.85;  // seconds the jaws take to open and close
  int pred = -1, prey = -1;  // indices into fish_
  double age = 0;            // seconds since the predator made up its mind
  double lunge = -1;         // seconds since it struck, < 0 before
  double timer = 8;          // seconds until the next one
  double since = 99;         // seconds since the last snap
  Vec3 at;                   // where it struck, and for how long that spot is feared
  double scatter = 0;
  double size = 0;           // of the predator
};

// The sea's daily rhythm in 240 seconds.
struct Tide { std::string_view st, label; double lv, flow, act, sarashi; };
constexpr std::array<std::string_view, 4> kTides{"rising_fast", "high_slack", "falling_fast", "low_slack"};
constexpr std::array<std::string_view, 4> kTideLabels{"上げ三分", "満潮潮止まり", "下げ七分", "干潮潮止まり"};
constexpr std::array<double, 4> kTideStart{0.1845, 0.43, 0.8155, 0.93};  // where a chosen tide sets in
constexpr double kTidePeriod = 240;

// Coherent 3D toroidal sardine bait ball migrating across all three monitors, contracting and parting on attack.
struct BaitBall {
  bool active = false;
  Vec3 center{2200, 880, 0.74};
  Vec3 vel{};
  Vec3 goal{2200, 880, 0.74};
  double goalTimer = 0;
  double radius = 245;       // 250 calm -> 140 under predator attack
  double swirlSign = 1.0;    // +1 or -1 azimuthal vortex sense
  double threat = 0;         // 0..1 global alarm level
  double raidTimer = 10.0;   // every 9-16s a predator cleaves through the ball
  int raider = -1;           // fish_ index of raiding suzuki / hiramasa
  double raidLeft = 0;       // 2.8s raid duration
  Vec3 raidDir{1, 0, 0};     // cleave direction through center
  bool passedCenter = false;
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
  int food = -1;             // Food of the planted tank; -1 elsewhere
};

// Line, lure and whatever hangs on it.
struct Rig {
  enum class St { Idle, Dropping, Dangling, Strike, Fighting, Landed, BrokeOff, HookOut, Cooldown };
  St st = St::Idle;
  Lure lure = Lure::None;
  double age = 0, dur = 0;   // seconds in this state, planned length
  int screen = 2;
  double tx = 0, ty = 0;     // where the line enters the water
  double x = 0, y = 0, z = kRigZ;  // hook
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
  // The hook: where it sits, what is left of its hold, how worn the leader is, and what will come of it.
  enum class Fate { None, Landed, Snapped, Cut, Out };
  HookSpot hook = HookSpot::None;
  int hside = 1;
  double hold = 1, wear = 0, frail = 1, fight = 6, snag = 0;  // snag: how far the line has slid to a foul hook
  Fate fate = Fate::None;
  // Before the take: fear of the live bait, or the knocking of a cautious mouth.
  double panic = 0, alarm = 0;
  int taps = 0;
  double tapTimer = 0, tapAge = 9;
  double fy = 0, bob = 0, dip = 15, plunge = 150;  // float: height on the wire, below the film, for a nibble, for a take
  double pitch = 0;          // metal jig: seconds into the current jerk and fall
  double climb = 0;          // how far the jerks have brought it up
  bool onFall = true;        // whether this one will be taken while it flutters down

  bool active() const { return st != St::Idle && st != St::Cooldown; }
  bool hooked() const { return st == St::Strike || st == St::Fighting || st == St::Landed; }
  bool freed() const { return st == St::BrokeOff || st == St::HookOut; }
  bool fly() const { return lure == Lure::DryFly || lure == Lure::StreamerFly; }
  bool on() const { return hooked() && !bait; }
  static constexpr double kJerk = 1.05, kFall = 0.55;
  bool jerking() const { return pitch < kJerk; }
  int knocks() const { return lure == Lure::Fukase ? 2 : lure == Lure::IshidaiRig ? 3 : 0; }  // before a real take
};
constexpr std::array<std::string_view, 9> kRigNames{
    "IDLE", "DROPPING", "DANGLING", "STRIKE", "FIGHTING", "LANDED", "BROKE_OFF", "HOOK_OUT", "COOLDOWN"};

// The mosasaur's ambush: something struggles at the surface, the hunter dives below it, surges up and strikes.
struct Ambush {
  enum class St { Idle, Stalk, Surge, Strike, Retreat };
  St st = St::Idle;
  double age = 0;            // seconds in this state
  int screen = 1;
  double x = 0, y = 0;       // the prey
  double dir = 1;            // heading of the attack, +1 right
  double pitchRate = 0;
  double nextStir = 0;       // seconds until the prey splashes again
  int waves = 0;             // shock waves still to come
  bool active() const { return st != St::Idle; }
};
constexpr std::array<std::string_view, 5> kAmbushNames{"IDLE", "STALK", "SURGE", "STRIKE", "RETREAT"};

// The mermaid's course. She sweeps to and fro through all three monitors, each turn on the other side of the
// last one, so that her path seen from above is a long figure of eight.
struct Mermaid {
  Fish body;
  bool present = false;      // in the water, or still fading out of it
  double shown = 0;          // 0 dissolved .. 1 there
  double course = 1;         // +1 to the right, -1 to the left
  double swell = 0;          // phase of the climbs and dives
  double dive = 0;           // phase of her journeys into the blue and back to the viewer
  double breath = 0;         // phase of the cadence: a run of kicks, then a long glide
  double side = 1;           // +1 comes about toward the viewer, -1 away
  Vec3 lure;                 // a ripple or some food that caught her eye
  double keen = 0;           // seconds until she loses interest in it
  double greet = 0;          // 0 .. 1: turned toward the viewer while she passes it
};

// Moments the viewers should see or hear, handed to the network thread.
struct Moment {
  enum class Kind { Ripple, Splash, Strike, Struggle, FlyCast, FlyTake, Gulp, Frenzy, Puff, WaterChange, Prey, Breach, BaitRaid,
                    BaitPanic, HookOut, DragRun, Predation, FeedingShow } kind;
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

// ---------------------------------------------------------------------------------------------
// Minimal JSON reader for action requests and the saved tank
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

constexpr std::array<std::string_view, 4> kLightings{"day", "sunset", "deepnight", "biolum"};
constexpr std::array<std::string_view, 14> kSounds{
    "keiryu", "shitsugen", "mangrove", "coral", "kelp", "churaumi", "aquarium",
    "whale", "primeval", "ambient", "trench", "arctic", "antarctic", "suikinkutsu"};

// ---------------------------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------------------------
class World {
 public:
  explicit World(uint32_t seed) : rng_(seed), current_(rng_) {
    for (size_t i = 0; i < kHabitats.size(); ++i) mermaidIn_[i] = kHabitats[i].mermaid;
    layout();
    restock();
  }

  // --- raising -------------------------------------------------------------------------------
  bool raising() const { return habitat_->raising; }
  void serve(Food food, double wx, double wy) {
    tank_.serve(food);
    saveDue_ = true;
    if (!raising()) return;
    wx = clampd(wx, 10, kWorldW - 10);
    wy = clampd(wy, 5, kWorldH - 60);
    const Diet& diet = kDiets[static_cast<size_t>(food)];
    for (int i = 0; i < diet.count; ++i) {
      if (pellets_.size() >= 180) pellets_.pop_front();
      const double a = uni(0, kTau), r = (food == Food::Krill ? 84 : food == Food::Pellet ? 52 : 100) * std::sqrt(uni(0, 1));
      Pellet p{nextPellet_++, clampd(wx + r * std::cos(a), 5, kWorldW - 5), wy + r * std::sin(a) * 0.5,
               uni(0.74, 0.94), uni(-26, 26), uni(-8, 26), uni(0, kTau), 0, 0};
      p.food = static_cast<int>(food);
      pellets_.push_back(p);
    }
    if (food == Food::LiveFish || food == Food::Squid) {  // blood in the water
      frenzy_ = 9.0;
      frenzyAt_ = {wx, wy, 0.86};
    }
  }
  void changeWater() {
    tank_.changeWater();
    saveDue_ = true;
    if (raising()) moment(Moment::Kind::WaterChange, kWorldW * 0.5, 900);
  }
  void cleanFilter() { tank_.cleanFilter(); saveDue_ = true; }
  void setHeater(double c) { tank_.heater = clampd(c, 22, 30); saveDue_ = true; }
  void toggleAeration() { tank_.aeration = !tank_.aeration; saveDue_ = true; }
  void resetRaising() { tank_ = Tank{}; saveDue_ = true; }

  // Something stirred the water here: puffers/harisenbon take fright, dolphins, seals and puffers come to look.
  bool puffable(const Fish& f) const {
    const std::string_view k = spec(f).key;
    return k == "puffer" || k == "harisenbon";
  }
  bool hasPuffable() const {
    return std::any_of(habitat_->species.begin(), habitat_->species.end(), [](const Species& sp) {
      const std::string_view k = sp.key;
      return k == "puffer" || k == "harisenbon";
    });
  }
  void poke(double x, double y, bool fright = true) {
    curio_ = {x, y, 0};
    curious_ = 7.0;
    mermaid_.lure = curio_;
    mermaid_.keen = 26.0;
    if (fright && hasPuffable()) startle(x, y, 240);
  }
  // Inflates every puffer/harisenbon within reach of the point; returns how many.
  int startle(double x, double y, double reach) {
    if (!hasPuffable()) return 0;
    int n = 0;
    for (auto& f : fish_)
      if (puffable(f) && std::hypot(f.pos.x - x, f.pos.y - y) < reach) { inflate(f); ++n; }
    return n;
  }
  int startleNearest(double x, double y) {
    if (!hasPuffable()) return 0;
    Fish* best = nullptr;
    double bestD = raising() ? 420 : 1e9;
    for (auto& f : fish_) {
      if (f.away > 0 || !puffable(f)) continue;
      const double d = std::hypot(f.pos.x - x, f.pos.y - y);
      if (d < bestD) { bestD = d; best = &f; }
    }
    if (best) inflate(*best);
    return best ? 1 : 0;
  }

  void putRaising(std::string& o) const {
    const Tank& k = tank_;
    o += "{\"tank\":{\"temp_c\":"; putNum(o, k.temp, 2);
    o += ",\"heater_c\":"; putNum(o, k.heater, 1);
    o += ",\"ph\":"; putNum(o, k.ph, 2);
    o += ",\"no2\":"; putNum(o, k.no2, 3);
    o += ",\"o2\":"; putNum(o, k.o2, 1);
    o += ",\"filter_health\":"; putNum(o, k.filter, 1);
    o += ",\"clarity\":"; putNum(o, k.clarity, 1);
    o += ",\"aeration\":"; o += k.aeration ? "true" : "false";
    o += ",\"day_count\":"; putNum(o, k.days, 3);
    o += ",\"water_change_fx\":"; putNum(o, k.surge, 3);
    o += ",\"feed_mode\":\""; o += kFoods[static_cast<size_t>(k.food)];
    o += "\",\"frenzy\":"; putNum(o, raising() ? frenzy_ : 0, 2);
    o += ",\"warning\":\""; o += k.warning();
    o += "\"},\"fish\":[";
    for (size_t i = 0; i < kKeeps.size(); ++i) {
      const Raised& r = k.fish[i];
      const Fish* body = nullptr;  // only while the tank is on show
      if (raising()) for (const auto& f : fish_) if (f.keep == static_cast<int>(i)) { body = &f; break; }
      if (i) o += ',';
      o += "{\"id\":"; putInt(o, body ? body->id : 0);
      o += ",\"species\":\""; o += kAmazonSpecies[static_cast<size_t>(kKeeps[i].sp)].key;
      o += "\",\"name\":\""; o += kKeeps[i].name;
      o += "\",\"count\":"; putInt(o, kKeeps[i].count);
      o += ",\"length_cm\":"; putNum(o, r.cm, 2);
      o += ",\"max_cm\":"; putNum(o, kBreeds[static_cast<size_t>(kKeeps[i].sp)].maxCm, 1);
      o += ",\"sz\":"; putNum(o, k.units(i), 2);
      o += ",\"hunger\":"; putNum(o, r.hunger, 1);
      o += ",\"health\":"; putNum(o, r.health, 1);
      o += ",\"bond\":"; putNum(o, r.bond, 1);
      o += ",\"stage\":\""; o += k.stage(i);
      o += "\",\"puff\":"; putNum(o, body ? body->puff : 0, 3);
      o += '}';
    }
    o += "]}";
  }

  // The saved state, when it is time to write it: right after care, otherwise every 15 s.
  std::optional<std::string> takeSave(bool force = false) {
    if (!force && !saveDue_ && saveTimer_ > 0) return std::nullopt;
    saveDue_ = false;
    saveTimer_ = 15;
    const Tank& k = tank_;
    std::string o = "{\"version\":1,\"tank\":{";
    const auto num = [&o](const char* key, double v) { o += '"'; o += key; o += "\":"; putNum(o, v, 4); o += ','; };
    num("temp_c", k.temp); num("heater_c", k.heater); num("ph", k.ph); num("no2", k.no2); num("o2", k.o2);
    num("filter_health", k.filter); num("clarity", k.clarity); num("haze", k.haze); num("day_count", k.days);
    o += "\"aeration\":"; o += k.aeration ? "true" : "false";
    o += ",\"feed_mode\":\""; o += kFoods[static_cast<size_t>(k.food)];
    o += "\"},\"fish\":[";
    for (size_t i = 0; i < kKeeps.size(); ++i) {
      if (i) o += ',';
      o += "{\"species\":\""; o += kAmazonSpecies[static_cast<size_t>(kKeeps[i].sp)].key;
      o += "\",";
      num("length_cm", k.fish[i].cm); num("hunger", k.fish[i].hunger); num("health", k.fish[i].health);
      o += "\"bond\":"; putNum(o, k.fish[i].bond, 4);
      o += '}';
    }
    o += ']';
    if (log_.total > 0) {  // a tank nobody has fished in is saved exactly as before
      o += ",\"fishing_records\":{";
      putRecords(o, CatchLog::kKept);
      o += '}';
    }
    o += "}\n";
    return o;
  }
  // Anything missing or out of range falls back to a sane value; false if the text is not a saved tank at all.
  bool restore(std::string_view text) {
    const auto doc = JsonReader::parse(text);
    const Json* t = doc && doc->type == Json::T::Obj ? doc->get("tank") : nullptr;
    const Json* list = t ? doc->get("fish") : nullptr;
    if (!t || t->type != Json::T::Obj || !list || list->type != Json::T::Arr) return false;
    Tank k;
    k.temp = t->number("temp_c", k.temp);
    k.heater = t->number("heater_c", k.heater);
    k.ph = t->number("ph", k.ph);
    k.no2 = t->number("no2", k.no2);
    k.o2 = t->number("o2", k.o2);
    k.filter = t->number("filter_health", k.filter);
    k.haze = clampd(t->number("haze", 1.0 - clampd(k.filter, 0, 100) / 100.0), 0, 1);
    k.days = clampd(t->number("day_count", 0), 0, 1e7);
    if (const Json* a = t->get("aeration"); a && a->type == Json::T::Bool) k.aeration = a->num > 0;
    if (const auto it = std::find(kFoods.begin(), kFoods.end(), t->text("feed_mode")); it != kFoods.end())
      k.food = static_cast<Food>(it - kFoods.begin());
    for (size_t i = 0; i < kKeeps.size() && i < list->arr.size(); ++i) {
      const Json& r = list->arr[i];
      if (r.text("species") != kAmazonSpecies[static_cast<size_t>(kKeeps[i].sp)].key) continue;
      k.fish[i].cm = r.number("length_cm", k.fish[i].cm);
      k.fish[i].hunger = r.number("hunger", k.fish[i].hunger);
      k.fish[i].health = r.number("health", k.fish[i].health);
      k.fish[i].bond = r.number("bond", k.fish[i].bond);
    }
    k.settle();
    k.clarity = clampd(t->number("clarity", k.clearness()), 0, 100);
    tank_ = k;
    if (const Json* r = doc->get("fishing_records"); r && r->type == Json::T::Obj) restoreRecords(*r);
    return true;
  }

  // --- the fishing game: what the player does ------------------------------------------------
  // Each returns an empty string, or why it is not possible right now.
  bool gameOn() const { return game_.on; }
  bool fishable() const {
    return std::any_of(kQuarry.begin(), kQuarry.end(), [&](const Quarry& q) { return q.habitat == habitat_->key; });
  }
  // unseen: nobody is watching, so the fish may simply be put in front of the player.
  void setGame(bool on, int screen, bool unseen) {
    const bool moved = on && (!game_.on || game_.screen != screen);
    if (game_.on == on && !moved) { game_.unattended = 0; return; }
    dropLine();
    const double drag = game_.drag;
    game_ = Game{};
    game_.on = on;
    game_.screen = screen;
    game_.drag = drag;
    if (!on) {
      rigTimer_ = nextCast();
      return;
    }
    if (unseen) restock();
    else gather();
  }
  std::string_view gameCast(double nx, double ny) {
    if (!game_.on) return "game mode is off";
    if (!fishable()) return "nobody fishes in this habitat";
    if (game_.st != Game::St::Idle && !game_.ended()) return "the line is already in the water";
    dropLine();
    Game& g = game_;
    const auto s = static_cast<size_t>(g.screen);
    const auto& def = kScreens[s];
    const double x0 = screenX_[s];
    g.unattended = 0;
    g.hx = clampd(nx, 0.08, 0.92) * def.w;
    g.sink = river() ? habitat_->surface[s] : def.y;
    const auto [lo, hi] = band(x0 + g.hx);
    // Nothing flies over a river: a lure sent above the surface lands on it.
    g.hy = clampd(def.y + clampd(ny, 0.08, 0.92) * def.h, river() ? g.sink + 6 : def.y + 40, hi - 30);
    rig_ = Rig{};
    rig_.lure = lure_ != Lure::None ? lure_ : primeval() ? Lure::Aoriika : Lure::StreamerFly;
    rig_.screen = g.screen;
    rig_.tx = x0 + clampd(g.hx + (g.hx < def.w * 0.5 ? 1 : -1) * uni(60, 130), 30, def.w - 30);
    rig_.ty = def.y;
    rig_.x = x0 + g.hx;
    rig_.y = def.y - 10;
    rig_.z = kRigZ;
    rig_.bait = true;
    dressRig();
    const int k = gameTaker(rig_.x, g.hy);
    if (k < 0) { dropLine(); return "no fish is around"; }
    rig_.taker = k;
    const Fish& f = fish_[static_cast<size_t>(k)];
    // A cast that lands in front of a fish is taken almost at once.
    const double d = std::hypot(f.pos.x - rig_.x, f.pos.y - g.hy);
    g.biteAt = clampd((2.5 + std::max(0.0, d - 240) / 430 + uni(0, d < 300 ? 0.5 : 1.1)) * lerp(1.12, 0.86, zest()), 2.3, 5.6);
    g.sinceCast = 0;
    enter(Rig::St::Dropping, kCastTime);
    turn(Game::St::Casting);
    g.quarry = quarry(f.sp);
    return "";
  }
  std::string_view gameHookset() {
    if (!game_.on) return "game mode is off";
    if (game_.st != Game::St::Bite) return "nothing is biting";
    Game& g = game_;
    Fish& f = taker();
    // Too soon and the hook only finds the lips, too late and the bait has gone down the throat.
    setHook(g.age < 0.22 ? kHasty : g.age <= 0.72 ? kTimely : g.age <= 1.05 ? kSlow : kLate);
    g.hook = rig_.hook;
    g.hside = rig_.hside;
    g.hold = rig_.hold;
    g.wear = 0;
    g.unattended = 0;
    g.progress = 0.22;
    g.tension = 0.35;
    g.stamina = 1.0;
    g.reeling = false;
    g.running = uni(0, 1) < 0.5;
    g.runTimer = g.running ? uni(0.8, 1.4) : uni(0.9, 1.6);
    g.splashTimer = 0.4;
    g.taut = g.slack = 0;
    g.strikeY = f.pos.y;
    g.side = f.pos.x < screenX_[static_cast<size_t>(g.screen)] + kScreens[static_cast<size_t>(g.screen)].w * 0.5 ? 1 : -1;
    measure(f);
    enter(Rig::St::Fighting, 1e9);
    turn(Game::St::Fighting);
    const bool big = f.size > 170;
    moment(rig_.fly() ? Moment::Kind::FlyTake : Moment::Kind::Strike, rig_.x, rig_.y, big);
    moment(Moment::Kind::Ripple, rig_.x, rig_.y);
    moment(Moment::Kind::Struggle, rig_.x, rig_.y);
    if (g.running) moment(Moment::Kind::DragRun, rig_.x, rig_.y, big);
    return "";
  }
  std::string_view gameReel(bool reeling) {
    if (!game_.on) return "game mode is off";
    if (reeling && game_.st != Game::St::Fighting) return "no fish is on the line";
    game_.unattended = 0;
    game_.reeling = reeling;  // letting go is always fine: the fight may have ended a moment ago
    return "";
  }
  std::string_view gameDrag(double drag) {
    if (!game_.on) return "game mode is off";
    game_.unattended = 0;
    game_.drag = clampd(drag, 0.25, 0.95);
    return "";
  }
  std::string_view gameCancel() {
    if (!game_.on) return "game mode is off";
    game_.unattended = 0;
    dropLine();
    turn(Game::St::Idle);
    return "";
  }

  void putGame(std::string& o) const {
    const Game& g = game_;
    const bool known = g.st == Game::St::Fighting || g.ended();  // until it is hooked nobody knows what bites
    const bool sized = known && g.quarry && g.cm > 0;
    o += "{\"on\":"; o += g.on ? '1' : '0';
    o += ",\"st\":\""; o += kGameNames[static_cast<size_t>(g.st)];
    o += "\",\"sp\":\""; if (sized) o += g.quarry->species;
    o += "\",\"name\":\""; if (sized) o += g.name;
    o += "\",\"tension\":"; putNum(o, g.tension, 3);
    o += ",\"progress\":"; putNum(o, g.progress, 3);
    o += ",\"stamina\":"; putNum(o, g.stamina, 2);
    o += ",\"drag\":"; putNum(o, g.drag, 2);
    o += ",\"running\":"; o += g.running ? '1' : '0';
    o += ",\"bite\":"; putNum(o, g.bite, 2);
    o += ",\"reeling\":"; o += g.reeling ? '1' : '0';
    o += ",\"cm\":"; putNum(o, sized ? g.cm : 0, 1);
    o += ",\"kg\":"; putNum(o, sized ? g.kg : 0, 2);
    o += ",\"rank\":\""; if (sized) o += kRanks[static_cast<size_t>(g.rank)];
    o += "\",\"record\":"; o += sized && g.record ? '1' : '0';
    o += ",\"catches\":"; putInt(o, log_.total);
    o += ",\"hook\":\""; o += kHookNames[static_cast<size_t>(g.hook)];
    o += "\",\"hside\":"; putInt(o, g.hside);
    o += ",\"hold\":"; putNum(o, g.hold, 3);
    o += ",\"why\":\""; o += g.why;
    o += "\"}";
  }
  // The members "records", "total_catches" and "recent_catches", without the braces around them.
  void putRecords(std::string& o, size_t shown = CatchLog::kShown) const {
    o += "\"records\":{";
    for (size_t i = 0; i < log_.best.size(); ++i) {
      const auto& b = log_.best[i];
      if (i) o += ',';
      o += '"'; o += b.species;
      o += "\":{\"name\":\""; o += b.name;
      o += "\",\"count\":"; putInt(o, b.count);
      o += ",\"best_cm\":"; putNum(o, b.cm, 1);
      o += ",\"best_kg\":"; putNum(o, b.kg, 2);
      o += ",\"best_rank\":\""; o += kRanks[static_cast<size_t>(b.rank)];
      o += "\"}";
    }
    o += "},\"total_catches\":"; putInt(o, log_.total);
    o += ",\"recent_catches\":[";
    for (size_t i = 0; i < std::min(shown, log_.recent.size()); ++i) {
      const auto& c = log_.recent[i];
      if (i) o += ',';
      o += "{\"species\":\""; o += c.species;
      o += "\",\"name\":\""; o += c.name;
      o += "\",\"cm\":"; putNum(o, c.cm, 1);
      o += ",\"kg\":"; putNum(o, c.kg, 2);
      o += ",\"rank\":\""; o += kRanks[static_cast<size_t>(c.rank)];
      o += "\",\"is_record\":"; o += c.record ? "true" : "false";
      o += ",\"at\":"; putInt(o, static_cast<long long>(c.at));
      o += '}';
    }
    o += ']';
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
      lure_ = h.lure;
      restock();
      return true;
    }
    return false;
  }

  // Each habitat remembers for itself whether the mermaid is welcome.
  bool mermaid() const { return mermaidIn_[static_cast<size_t>(habitat_ - kHabitats.data())]; }
  void setMermaid(bool on) {
    mermaidIn_[static_cast<size_t>(habitat_ - kHabitats.data())] = on;
    if (on && !mermaid_.present) summon(0);  // while she is still fading away, the same mermaid comes back
  }

  // Casts now, with whatever is on the line. Returns an empty string, or why it is not possible.
  std::string_view cast() {
    if (game_.on) return "a player holds the rod";  // the only one
    if (!hasAngler()) return habitat_->lures[0] == Lure::None ? "nobody fishes in this habitat" : "choose a lure first";
    if (rig_.active()) return "a rig is already in the water";
    return startRig() ? "" : "no fish is around";
  }
  bool hasAngler() const { return lure_ != Lure::None; }

  // --- tackle ----------------------------------------------------------------------------------
  std::string_view lure() const { return kLureNames[static_cast<size_t>(lure_)]; }
  // False if this habitat is not fished that way. An empty name puts the rod away where it usually rests.
  bool setLure(std::string_view v) {
    const auto it = std::find(kLureNames.begin(), kLureNames.end(), v);
    if (it == kLureNames.end()) return false;
    const Lure next = static_cast<Lure>(it - kLureNames.begin());
    const auto& all = habitat_->lures;
    if (next == Lure::None ? habitat_->lure != Lure::None || all[0] == Lure::None : std::find(all.begin(), all.end(), next) == all.end())
      return false;
    if (next == lure_) return true;
    lure_ = next;
    // A line without a fish on it comes in for the change; a fight goes on with what it began with.
    if (game_.on) {
      if (game_.st == Game::St::Casting || game_.st == Game::St::Waiting) { dropLine(); turn(Game::St::Idle); }
    } else if (rig_.st == Rig::St::Dropping || rig_.st == Rig::St::Dangling) {
      dropLine();
    }
    if (!game_.on && !rig_.active()) rigTimer_ = unattendedRod() ? uni(3, 6) : 1e9;
    return true;
  }
  bool cycleLure() {
    const auto& all = habitat_->lures;
    if (all[0] == Lure::None) return false;
    const auto it = std::find(all.begin(), all.end(), lure_);
    const size_t next = lure_ == Lure::None || it == all.end() ? 0 : static_cast<size_t>(it - all.begin()) + 1;
    return setLure(kLureNames[static_cast<size_t>(next < all.size() && all[next] != Lure::None ? all[next] : all[0])]);
  }

  // --- tide ------------------------------------------------------------------------------------
  Tide tide() const {
    const double p = tidePhase_;
    const size_t k = p < 0.09 || p >= 0.91 ? 3 : p < 0.41 ? 0 : p < 0.59 ? 1 : 2;
    const double run = smooth(0.25, 0.95, std::abs(std::sin(kTau * p)));  // hardly any at the turn of the tide
    const double lv = 0.5 - 0.5 * std::cos(kTau * p);
    const double swell = smooth(0, 1.1, surgeAge_) * std::exp(-std::max(0.0, surgeAge_ - 1.6) / 3.4);
    const double white = habitat_->surf ? clampd(0.06 + 0.10 * run + 0.06 * lv + surgePeak_ * swell, 0, 1) : 0;
    return {kTides[k], kTideLabels[k], lv, lerp(0.35, 1.45, run), lerp(0.52, 1.48, run), white};
  }
  bool setTide(std::string_view v) {
    const auto it = std::find(kTides.begin(), kTides.end(), v);
    if (it == kTides.end()) return false;
    tidePhase_ = kTideStart[static_cast<size_t>(it - kTides.begin())];
    return true;
  }
  void cycleTide() {
    const auto k = static_cast<size_t>(std::find(kTides.begin(), kTides.end(), tide().st) - kTides.begin());
    tidePhase_ = kTideStart[(k + 1) % kTides.size()];
  }
  void putTide(std::string& o) const {
    const Tide w = tide();
    o += "{\"st\":\""; o += w.st;
    o += "\",\"label\":\""; o += w.label;
    o += "\",\"lv\":"; putNum(o, w.lv, 3);
    o += ",\"flow\":"; putNum(o, w.flow, 3);
    o += ",\"act\":"; putNum(o, w.act, 3);
    o += ",\"sarashi\":"; putNum(o, w.sarashi, 3);
    o += '}';
  }

  // Sends the mosasaur after something at the surface. False elsewhere, or while it is already hunting.
  bool ambush() {
    if (!primeval() || ambush_.active()) return false;
    const auto it = std::find_if(fish_.begin(), fish_.end(), [](const Fish& q) { return q.sp == kMosasaurus; });
    if (it == fish_.end()) return false;
    Fish& f = *it;
    // The best prey lies a good run-up ahead; otherwise the hunter has to come about first.
    struct Spot { int screen; double u; };
    constexpr std::array<Spot, 5> spots{{{1, 0.32}, {1, 0.50}, {1, 0.68}, {2, 0.30}, {2, 0.44}}};
    const double facing = std::cos(f.yaw) >= 0 ? 1 : -1;
    double best = 1e9;
    for (const auto& s : spots) {
      const auto k = static_cast<size_t>(s.screen);
      const double x = screenX_[k] + s.u * kScreens[k].w, lead = (x - f.pos.x) * facing;
      const double cost = (lead > 0 ? std::abs(lead - 1350) / 420 + (lead < 650 ? 7 : 0) : 3.5 + std::abs(-lead - 1500) / 420) + uni(0, 1.8);
      if (cost >= best) continue;
      best = cost;
      ambush_ = Ambush{};
      ambush_.screen = s.screen;
      ambush_.x = x;
      ambush_.y = kScreens[k].y + (kScreens[k].portrait ? 100 : 78);
    }
    ambush_.st = Ambush::St::Stalk;
    ambush_.dir = ambush_.x >= f.pos.x ? 1 : -1;
    ambush_.nextStir = uni(0.6, 0.9);
    ambushTimer_ = uni(42, 68);  // from one attack to the next
    f.turnLatch = 0;
    moment(Moment::Kind::Prey, ambush_.x, ambush_.y, true);
    moment(Moment::Kind::Ripple, ambush_.x, ambush_.y);
    return true;
  }
  bool primeval() const { return habitat_->primeval; }
  bool giant(const Fish& f) const { return primeval() && spec(f).szHi > 350; }
  std::string_view ambushState() const { return kAmbushNames[static_cast<size_t>(ambush_.st)]; }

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
    mermaid_.body.pos.x = remap(mermaid_.body.pos.x);
    mermaid_.lure.x = remap(mermaid_.lure.x);
    if (baitBall_.active) {
      baitBall_.center.x = remap(baitBall_.center.x);
      baitBall_.goal.x = remap(baitBall_.goal.x);
    }
    for (auto& p : pellets_) p.x = remap(p.x);
    const auto rs = static_cast<size_t>(rig_.screen);
    for (double* x : {&rig_.tx, &rig_.x, &rig_.run.x, &rig_.sx}) *x += screenX_[rs] - oldX[rs];
    if (primeval() && ambush_.active()) {
      const auto as = static_cast<size_t>(ambush_.screen);
      ambush_.x += screenX_[as] - oldX[as];
      for (const auto& f : fish_)
        if (f.sp == kMosasaurus && ambush_.st == Ambush::St::Stalk) ambush_.dir = ambush_.x >= f.pos.x ? 1 : -1;
    }
    for (auto& g : groups_) g.timer = 0;
  }
  void cycleOrder() {
    const auto it = std::find(kPresets.begin(), kPresets.end(), order_);
    const size_t i = it == kPresets.end() ? 0 : static_cast<size_t>(it - kPresets.begin());
    setOrder(kPresets[(i + 1) % kPresets.size()]);
  }

  void feed(double wx, double wy) {
    if (raising()) return serve(tank_.food, wx, wy);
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

  // The keeper's round: food for everyone, from one end of the water to the other.
  void feedingShow() {
    constexpr int kMorsels = 112;
    if (raising()) { tank_.serve(tank_.food); saveDue_ = true; }
    for (int i = 0; i < kMorsels; ++i) {
      if (pellets_.size() >= 280) pellets_.pop_front();
      const double x = clampd(lerp(260, 4140, (i + 0.5) / kMorsels) + uni(-14, 14), 260, 4140);
      const double film = river() ? surfaceAt(x) : band(x).first;
      Pellet p{nextPellet_++, x, film + 6 + 11.0 * (i * 7 % 16) + uni(0, 9), uni(0.72, 0.94), uni(-22, 22), uni(-8, 26), uni(0, kTau), 0, 0,
               river() && i % 5 < 2};
      if (raising()) p.food = static_cast<int>(tank_.food);
      pellets_.push_back(p);
    }
    moment(Moment::Kind::FeedingShow, 2200, 420, true);
  }

  void step() {
    t_ += kStep;
    if (!settling_) {  // the tank lives on while another habitat is on show
      tank_.step(kStep);
      saveTimer_ -= kStep;
    }
    curious_ = std::max(0.0, curious_ - kStep);
    frenzy_ = std::max(0.0, frenzy_ - kStep);
    stepTide();
    stepPellets();
    stepGroups();
    if (game_.on) stepGame();
    else stepRig();
    if (primeval() && !settling_ && (ambushTimer_ -= kStep) <= 0 && !(game_.on && rig_.active())) ambush();
    if (habitat_->wild && !settling_) stepChase();
    stepFish();
    stepJaws();
    if (!settling_ && mermaid_.present) stepMermaid();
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
    o += lure();
    o += "\",\"lures\":[";
    for (size_t i = 0; i < habitat_->lures.size() && habitat_->lures[i] != Lure::None; ++i) {
      if (i) o += ',';
      o += '"'; o += kLureNames[static_cast<size_t>(habitat_->lures[i])]; o += '"';
    }
    o += "],\"tide\":";
    putTide(o);
    o += ",\"flow\":";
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
      o += "\",\"label\":\""; o += s.label; o += '"';
      if (habitat_->ground) {
        o += ",\"ground\":[";
        const auto& g = (*habitat_->ground)[static_cast<size_t>(order_[i])];
        for (size_t k = 0; k < g.size(); ++k) { if (k) o += ','; putNum(o, g[k], 0); }
        o += ']';
      }
      o += '}';
    }
    o += "},\"presets\":[";
    for (size_t i = 0; i < kPresets.size(); ++i) {
      if (i) o += ',';
      putOrder(o, kPresets[i]);
    }
    o += "],\"species_count\":";
    putInt(o, static_cast<long long>(habitat_->species.size() + (mermaid() ? 1 : 0)));
    o += ",\"species_names\":{";
    for (size_t i = 0; i < habitat_->species.size(); ++i) {
      const auto& sp = habitat_->species[i];
      if (i) o += ',';
      o += '"'; o += sp.key; o += "\":\""; o += sp.name; o += '"';
    }
    if (mermaid()) { o += ",\""; o += kPrincess.key; o += "\":\""; o += kPrincess.name; o += '"'; }
    o += '}';
    o += ",\"mermaid\":"; o += mermaid() ? "true" : "false";
    o += ",\"creature_count\":";
    putInt(o, static_cast<long long>(fish_.size() + (mermaid() ? 1 : 0)));
    o += ",\"creatures_meta\":[";
    for (size_t i = 0; i < fish_.size() + (mermaid() ? 1 : 0); ++i) {
      const auto& f = i < fish_.size() ? fish_[i] : mermaid_.body;
      const auto& sp = i < fish_.size() ? spec(f) : kPrincess;
      const double age = i < fish_.size() ? ripeness(f) : 1.0;
      if (i) o += ',';
      o += "{\"id\":"; putInt(o, f.id);
      o += ",\"sp\":\""; o += sp.key;
      o += "\",\"name\":\""; o += stageName(sp.key, sp.name, age);
      o += "\",\"sz\":"; putNum(o, f.size, 1);
      o += ",\"swim_mode\":"; putInt(o, sp.mode);
      o += ",\"mat\":"; putNum(o, age, 2);
      o += '}';
    }
    o += "],\"raising\":";
    putRaising(o);
    if (primeval()) { o += ",\"hunt\":"; putAmbush(o); }
    o += ',';
    putRecords(o);
    if (game_.on) { o += ",\"game\":"; putGame(o); }
    o += '}';
    return o;
  }

  std::string frameJson() const {
    std::string o;
    o.reserve(4096);
    o += "{\"t\":";
    putNum(o, t_, 4);
    o += ",\"c\":[";
    for (size_t i = 0; i < fish_.size() + (mermaid_.present ? 1 : 0); ++i) {
      const auto& f = i < fish_.size() ? fish_[i] : mermaid_.body;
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
      const bool agape = f.jaw > 0.01;
      if (f.puff > 0.0005 || agape) { o += ','; putNum(o, f.puff > 0.0005 ? f.puff : 0, 3); }
      if (agape) { o += ','; putNum(o, f.jaw, 3); }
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
      if (p.food >= 0) { o += ','; putInt(o, 10 + p.food); o += ','; putNum(o, p.vx, 0); }  // 10 + Food, heading
      o += ']';
    }
    o += "],\"mermaid\":"; o += mermaid() ? "true" : "false";
    o += ",\"tide\":";
    putTide(o);
    o += ",\"rig\":";
    putRig(o);
    if (raising()) { o += ",\"raising\":"; putRaising(o); }
    if (primeval()) { o += ",\"hunt\":"; putAmbush(o); }
    if (game_.on) { o += ",\"game\":"; putGame(o); }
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
  bool iso() const { return habitat_->key == "iso" || habitat_->key == "okiai"; }  // rocks of the Pacific coast
  // The angler casts on his own only where he is used to; elsewhere the rod waits for a viewer.
  bool unattendedRod() const { return habitat_->restLo > 0 && lure_ != Lure::None; }
  double nextCast() { return unattendedRod() ? uni(habitat_->restLo, habitat_->restHi) : 1e9; }
  bool toTheFoam(const Fish& f) const { return is(f, kFoamLover) && (f.id * 7 + surges_) % 5 < 3; }  // others next time
  double ripeness(const Fish& f) const { return f.keep >= 0 ? clampd(tank_.share(static_cast<size_t>(f.keep)), 0, 1) : f.maturity; }
  enum Trait : uint8_t { kPercher = 1, kRaider = 2, kHunter = 4, kSmallFry = 8, kFoamLover = 16, kGrouper = 32 };
  bool is(const Fish& f, Trait t) const { return (traits_[static_cast<size_t>(f.sp)] & t) != 0; }
  // 0 at the turn of the tide .. 1 when it runs; captive animals are always the same.
  double zest() const { return habitat_->tank ? 0.5 : (act_ - 0.52) / 0.96; }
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
    if (game_.on) { game_.spooked = -1; turn(Game::St::Idle); }
    ambush_ = Ambush{};
    chase_ = Chase{};
    surgeAge_ = 99;
    mermaid_.present = false;
    rigTimer_ = 1e9;
    curious_ = frenzy_ = 0;
    layout();
    populate();
    const double now = t_;
    settling_ = true;
    for (int i = 0; i < 60 * 25; ++i) step();
    settling_ = false;
    t_ = now;
    moments_.clear();
    rigTimer_ = unattendedRod() ? habitat_->first : 1e9;
    chase_.timer = uni(7, 13);
    surgeTimer_ = uni(3, 7);
    if (baitBall_.active) {
      baitBall_.raider = -1;
      baitBall_.raidLeft = 0;
      baitBall_.raidTimer = uni(4.5, 8.5);  // first predator cleave arrives shortly after opening
    }
    if (primeval()) ambushTimer_ = uni(42, 68);
    if (mermaid()) summon(1);
  }

  void putAmbush(std::string& o) const {
    if (!ambush_.active()) { o += "null"; return; }
    o += "{\"st\":\""; o += ambushState();
    o += "\",\"wx\":"; putNum(o, ambush_.x, 1);
    o += ",\"wy\":"; putNum(o, ambush_.y, 1);
    o += ",\"age\":"; putNum(o, ambush_.age, 3);
    o += '}';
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
    o += ",\"hook\":\""; o += kHookNames[static_cast<size_t>(r.hook)];
    o += "\",\"hside\":"; putInt(o, r.hside);
    o += ",\"hold\":"; putNum(o, r.hold, 3);
    o += ",\"panic\":"; putNum(o, r.panic, 3);
    o += ",\"jaw\":"; putNum(o, r.taker < 0 ? 0 : fish_[static_cast<size_t>(r.taker)].jaw, 3);
    o += ",\"fy\":"; putNum(o, r.fy, 1);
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
    constexpr double bottom = 1430, tallBottom = 1800;
    // The two landscape monitors may differ; the change is spread around the point between them.
    const auto& tops = habitat_->top;
    const double mid = 0.5 * (screenX_[0] + screenX_[1] + kScreens[0].w), dir = screenX_[1] > screenX_[0] ? 1 : -1;
    const double top = lerp(tops[0], tops[1], smooth(-300, 300, (x - mid) * dir)), tallTop = tops[2], k = tallness(x);
    return {lerp(top, tallTop, k), lerp(bottom, tallBottom, k)};
  }
  // 1 on the portrait monitor, 0 on the others, with a ramp inside it.
  double tallness(double x) const {
    constexpr double ramp = 420;
    double k = 0;
    for (size_t i = 0; i < 3; ++i) {
      const auto s = static_cast<size_t>(order_[i]);
      if (!kScreens[s].portrait) continue;
      const double x0 = screenX_[s], x1 = x0 + kScreens[s].w;
      const double left = i == 0 ? 1.0 : smooth(x0 - 40, x0 + ramp, x);
      const double right = i == 2 ? 1.0 : 1.0 - smooth(x1 - ramp, x1 + 40, x);
      k = std::max(k, std::min(left, right));
    }
    return k;
  }

  // Height of the ground at x as seen at depth z: the farther away, the higher in the picture. This keeps a
  // distant fish above the distant sea floor instead of in front of the sand at the viewer's feet.
  double groundAt(double x, double z) const {
    if (!habitat_->ground) return 1e9;
    const double u = clampd((z - 0.3) * 10, 0, 7);
    const auto k = std::min<size_t>(6, static_cast<size_t>(u));
    const auto on = [&](int s) {
      const auto& g = (*habitat_->ground)[static_cast<size_t>(s)];
      return lerp(g[k], g[k + 1], u - static_cast<double>(k));
    };
    // The photographs do not meet at the same height: the step between two monitors is spread out.
    const int s = screenAt(x);
    const auto at = static_cast<size_t>(std::find(order_.begin(), order_.end(), s) - order_.begin());
    const double x0 = screenX_[static_cast<size_t>(s)], x1 = x0 + kScreens[static_cast<size_t>(s)].w;
    double y = on(s);
    if (at > 0 && x < x0 + 160) y = lerp(on(order_[at - 1]), y, 0.5 + 0.5 * clampd((x - x0) / 160, 0, 1));
    if (at < 2 && x > x1 - 160) y = lerp(on(order_[at + 1]), y, 0.5 + 0.5 * clampd((x1 - x) / 160, 0, 1));
    return y;
  }
  // Lowest height for the middle of a fish at depth z: its belly stays clear of the ground there.
  double lowest(const Fish& f, double x) const {
    const auto& sp = spec(f);
    if (sp.mode == kFlatfish || sp.habit == Habit::Crawler) return groundAt(x, f.pos.z) - 0.16 * drawn(f);
    return groundAt(x, f.pos.z) - (sp.habit == Habit::Bottom ? 0.17 * drawn(f) : 0.42 * sp.height * drawn(f) + 14);
  }
  double sandFloor(const Fish& f, double x) const {
    const double hi = band(x).second;
    const double half = f.size * spec(f).height * 0.5;
    return std::min(hi - half * 0.2, lowest(f, x));
  }
  // Goals among the rocks are for fish in front of them: behind a rock nobody would see them linger. Now and then
  // a group shelters behind one instead, half of it peeking out past the edge.
  void comeForward(Group& g) {
    const int s = screenAt(g.goal.x);
    const Species& sp = habitat_->species[static_cast<size_t>(g.sp)];
    std::array<const Reef*, 9> rocks{};
    size_t n = 0;
    for (const auto& r : habitat_->reefs) if (r.screen == s && r.rx < 380 && n < rocks.size()) rocks[n++] = &r;
    if (n > 0 && sp.habit != Habit::Bottom && !sp.lane && sp.szHi < 400 && g.centroid.z < kReefFront && uni(0, 1) < 0.34) {
      const Reef& r = *rocks[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
      const double side = uni(0, 1) < 0.5 ? -1 : 1, w = kScreens[static_cast<size_t>(s)].w;
      g.goal.x = screenX_[static_cast<size_t>(s)] + clampd(r.cx + side * r.rx * uni(0.55, 1.0), 60, w - 60);
      g.goal.y = r.cy - r.ry * uni(0.35, 0.80);
      g.goal.z = uni(0.40, 0.56);
      return;
    }
    for (const auto& r : habitat_->reefs) {
      if (r.screen != s) continue;
      const double cx = screenX_[static_cast<size_t>(s)] + r.cx;
      if (std::hypot((g.goal.x - cx) / r.rx, (g.goal.y - r.cy) / r.ry) < 0.95) g.goal.z = std::max(g.goal.z, uni(kReefFront, 0.95));
    }
  }

  void populate() {
    baitBall_ = BaitBall{};
    baitSp_ = -1;
    predatorBits_ = 0;
    traits_.assign(habitat_->species.size(), 0);
    const auto among = [](std::string_view key, std::initializer_list<std::string_view> keys) {
      return std::find(keys.begin(), keys.end(), key) != keys.end();
    };
    for (int si = 0; si < static_cast<int>(habitat_->species.size()); ++si) {
      const auto& sp = habitat_->species[static_cast<size_t>(si)];
      if (sp.habit == Habit::BaitBall) {
        baitBall_.active = true;
        baitSp_ = si;
      }
      const std::string_view key = sp.key;
      if (among(key, {"suzuki", "hiramasa", "seal"})) predatorBits_ |= (1u << static_cast<unsigned>(si));
      uint8_t& t = traits_[static_cast<size_t>(si)];
      if (among(key, {"kajika", "haze", "kasago"})) t |= kPercher;
      if (among(key, {"suzuki", "hiramasa", "seal", "buri", "kanpachi", "bluefin_tuna", "orca"})) t |= kRaider;
      if (among(key, {"suzuki", "buri", "kanpachi", "hiramasa", "bluefin_tuna", "kue", "itou", "barramundi", "orca", "seal"})) t |= kHunter;
      if (among(key, {"suzuki", "gure", "ishidai", "hiramasa"})) t |= kFoamLover;
      if (key == "kue") t |= kGrouper;
      if (sp.mode == kCarangiform && sp.szHi < 160 && key != "puffer" && key != "harisenbon" && key != "seal" &&
          sp.habit != Habit::Lair && sp.habit != Habit::Bottom) t |= kSmallFry;
    }
    if (baitBall_.active) {
      const auto mid = static_cast<size_t>(order_[1]);
      const double bx = clampd(screenX_[mid] + uni(0.32, 0.68) * kScreens[mid].w, 500, kWorldW - 500);
      const auto [lo, hi] = band(bx);
      baitBall_.center = {bx, lerp(lo, hi, uni(0.28, 0.42)), uni(0.68, 0.80)};
      baitBall_.swirlSign = uni(0, 1) < 0.5 ? -1.0 : 1.0;
      pickBaitGoal();
    }

    int slot = static_cast<int>(uni(0, 3));
    int crawlerOrdinal = 0;
    for (int si = 0; si < static_cast<int>(habitat_->species.size()); ++si) {
      const auto& sp = habitat_->species[static_cast<size_t>(si)];
      int nth = 0, member = 0;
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
        if (const int near = lured(static_cast<int>(s), si); near != static_cast<int>(s)) {
          s = static_cast<size_t>(near);
          if (g.home >= 0) g.home = near;
        }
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
          comeOfAge(f, sp, g.deep, member++);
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
          if (sp.habit == Habit::BaitBall) initBaitSardine(f, sp, i, size);
          else if (sp.habit == Habit::Crawler) initCrawler(f, sp, crawlerOrdinal++);
          else if (sp.habit == Habit::Medusa) {
            f.pos.y = clampd(f.pos.y, lo + 95, hi - 120);
            f.yaw = uni(-kPi, kPi);
          } else if (sp.mode == kFlatfish) initFlatfish(f, sp, nth - 1);
          if (raising()) enroll(f, i);
          else if (habitat_->abyss) launch(f, i);
          else if (is(f, kPercher)) settleDown(f, sp);
          else if (primeval() && si == kMosasaurus) f.pos.x = std::cos(f.yaw) > 0 ? -600 : kWorldW + 600;
          fish_.push_back(f);
        }
        if (sp.habit == Habit::BaitBall) g.goal = baitBall_.center;
        groups_.push_back(g);
      }
    }
  }

  // Every kind is present in all its ages, the same ones each time: fry beside the old giants.
  void comeOfAge(Fish& f, const Species& sp, bool giant, int member) {
    if (giant) {
      f.maturity = member % 2 ? 0.86 : 0.95;
      f.size = uni(sp.bigLo, sp.bigHi);
      return;
    }
    if (sp.count < 2) {
      f.maturity = 0.86;
      f.size = uni(sp.szLo, sp.szHi);
      return;
    }
    // Steps of the golden section leave brothers of one group well apart in age, and use every age once.
    int stride = std::max(1, static_cast<int>(std::lround(sp.count * 0.618)));
    while (std::gcd(stride, sp.count) != 1) ++stride;
    const double age = static_cast<double>((member * stride + (sp.count > 2 ? 1 : 0)) % sp.count) / (sp.count - 1);
    f.maturity = lerp(0.08, 0.96, age);
    // A shoal of sardines is of one year and nearly of one size.
    f.size = 0.5 * (sp.szLo + sp.szHi) * (sp.habit == Habit::BaitBall ? lerp(0.88, 1.12, f.maturity) : lerp(0.58, 1.32, f.maturity));
  }

  // Ties a fish of the planted tank to its record.
  void enroll(Fish& f, int member) {
    int taken = 0;
    for (const auto& other : fish_) if (other.sp == f.sp) ++taken;
    for (size_t k = 0; k < kKeeps.size(); ++k) {
      if (kKeeps[k].sp != f.sp || (taken -= kKeeps[k].count) >= 0) continue;
      f.keep = static_cast<int>(k);
      f.build = kKeeps[k].count > 1 && member > 0 ? uni(0.92, 1.08) : 1.0;
      f.size = tank_.units(k) * f.build;
      break;
    }
    f.breath = uni(26, 38);
  }
  // The open sea: the blue whale enters from beyond the edge, the whale shark starts in view, the orcas are a bull and a smaller female.
  void launch(Fish& f, int member) {
    if (f.sp == kBlueWhale) {
      f.pos.x = std::cos(f.yaw) > 0 ? -700 : kWorldW + 700;
    } else if (f.sp == kOrca) {
      f.size = member == 0 ? uni(512, 534) : uni(446, 464);
      f.maturity = member == 0 ? 0.95 : 0.72;
      f.offset = member == 0 ? Vec3{70, -60, -0.03} : Vec3{-90, 80, 0.04};
    } else if (std::string_view(spec(f).key) == "whale_shark") {
      f.pos.x = uni(600, 2600);
      f.yaw = f.pos.x <= 2200 ? 0.0 : kPi;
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
      if (g.timer <= 0 || (dist < reach && sp.habit == Habit::Cruiser && !g.resting)) {
        pickGoal(g, sp);
        if (game_.on) crowdIn(g);
        if (sp.habit != Habit::Lair && sp.habit != Habit::Leviathan && sp.habit != Habit::BaitBall &&
            sp.habit != Habit::Crawler) comeForward(g);
      }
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
    if (sp.habit == Habit::Leviathan || sp.habit == Habit::Crawler) { g.timer = 60; return; }  // follows a course of its own
    if (sp.habit == Habit::BaitBall) { g.goal = baitBall_.center; g.timer = 4; return; }
    if (sp.habit == Habit::Medusa) return pickMedusa(g, sp);
    if (sp.habit == Habit::Lair) return pickLair(g, sp);
    if (sp.habit == Habit::Bottom) return pickLedge(g, sp);
    if (sp.habit == Habit::Stream) return pickLie(g, sp);
    if (sp.habit == Habit::Drifter) return pickHover(g, sp);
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
    const bool trench = primeval() && g.sp == kKronosaurus;  // the abyss beside picard's cliff is its home
    if (trench) {  // long patrols out over the plain and back
      if (here != 2) s = uni(0, 1) < 0.62 ? 2 : s;
      else if (uni(0, 1) < 0.80) s = uni(0, 1) < 0.65 ? 1 : 0;
    }
    s = lured(s, g.sp);
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double x0 = screenX_[static_cast<size_t>(s)];

    if (sp.habit == Habit::Reef && !habitat_->reefs.empty() && uni(0, 1) < 0.72) {
      // Patrol along the contour of one of this monitor's reef masses.
      std::array<const Reef*, 9> local{};
      size_t n = 0;
      for (const auto& r : habitat_->reefs) if (r.screen == s && n < local.size()) local[n++] = &r;
      if (n > 0) {
        const Reef& r = *local[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
        const double a = uni(0.08, 0.92) * kPi;
        g.goal.x = x0 + clampd(r.cx + r.rx * 0.95 * std::cos(a), 90, def.w - 90);
        const double y = r.cy - r.ry * std::sin(a) * uni(0.35, 1.12);
        const auto [lo, hi] = band(g.goal.x);
        g.goal.y = clampd(y, lerp(lo, hi, sp.fracLo), lerp(lo, hi, sp.fracHi));
      } else {
        g.goal.x = x0 + uni(0.16, 0.84) * def.w;
        const auto [lo, hi] = band(g.goal.x);
        g.goal.y = lerp(lo, hi, uni(sp.fracLo, sp.fracHi));
      }
    } else {
      g.goal.x = x0 + (trench && def.portrait ? uni(0.12, 0.52) : uni(0.12, 0.88)) * def.w;
      const auto [lo, hi] = band(g.goal.x);
      double frac = uni(sp.fracLo, sp.fracHi);
      if (!sp.lane && sp.fracLo < 0.5 && def.portrait && uni(0, 1) < 0.5)
        frac = uni(0, 1) < 0.5 ? uni(0.02, 0.16) : uni(0.76, 0.97);
      if (iso() && sp.fracLo < 0.5) frac = std::min(frac, uni(0.5, 1.0) * sp.fracHi);  // the deep water here belongs to the grouper
      g.goal.y = lerp(lo, hi, clampd(frac, sp.fracLo, sp.fracHi));
    }
    g.goal.z = uni(sp.zLo, sp.zHi);
    g.timer = sp.habit == Habit::Cruiser ? uni(35, 60) : uni(14, 32);
    g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
  }

  void pickMedusa(Group& g, const Species& sp) {
    if (g.home < 0 || uni(0, 1) < 0.42) g.home = quietScreen();
    const auto s = static_cast<size_t>(g.home);
    g.goal.x = clampd(screenX_[s] + uni(0.16, 0.84) * kScreens[s].w, 160, kWorldW - 160);
    const auto [lo, hi] = band(g.goal.x);
    g.goal.y = clampd(lerp(lo, hi, uni(sp.fracLo, sp.fracHi)), lo + 100, hi - 130);
    g.goal.z = uni(sp.zLo, sp.zHi);
    g.timer = uni(26, 52);
  }

  void pickLair(Group& g, const Species& sp) {
    int s = g.home;
    if (s < 0 || s > 2) s = 1;
    if (s != 2) s = uni(0, 1) < 0.58 ? 1 : 0;
    s = lured(s, g.sp);
    std::array<const Lair*, 8> local{};
    size_t n = 0;
    for (const auto& l : habitat_->lairs) if (l.screen == s && n < local.size()) local[n++] = &l;
    const double x0 = screenX_[static_cast<size_t>(s)];
    const auto& def = kScreens[static_cast<size_t>(s)];
    if (n > 0) {
      const Lair& l = *local[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
      g.goal = {x0 + l.x + uni(-60, 60), l.y + uni(-45, 45), uni(lerp(sp.zLo, sp.zHi, 0.35), lerp(sp.zLo, sp.zHi, 0.8))};
    } else {
      std::array<const Reef*, 9> rocks{};
      size_t nr = 0;
      for (const auto& r : habitat_->reefs) if (r.screen == s && nr < rocks.size()) rocks[nr++] = &r;
      if (nr > 0) {
        const Reef& r = *rocks[std::min(nr - 1, static_cast<size_t>(uni(0, static_cast<double>(nr))))];
        const double lx = clampd(r.cx + uni(-0.55, 0.55) * r.rx, 80.0, def.w - 80.0);
        const auto [lo, hi] = band(x0 + lx);
        const double ly = clampd(r.cy + uni(-0.25, 0.35) * std::min(r.ry, 220.0), lerp(lo, hi, sp.fracLo), lerp(lo, hi, sp.fracHi));
        g.goal = {x0 + lx, ly, uni(lerp(sp.zLo, sp.zHi, 0.35), lerp(sp.zLo, sp.zHi, 0.8))};
      } else {
        const double lx = uni(0.2, 0.8) * def.w;
        const auto [lo, hi] = band(x0 + lx);
        g.goal = {x0 + lx, lerp(lo, hi, uni(sp.fracLo, sp.fracHi)), uni(sp.zLo, sp.zHi)};
      }
    }
    if (uni(0, 1) < (raising() ? 0.60 : 0.42)) {  // a stately round in front of the rocks
      g.goal.x = x0 + uni(0.2, 0.8) * def.w;
      const auto [lo, hi] = band(g.goal.x);
      g.goal.y = lerp(lo, hi, uni(sp.fracLo, 0.88));
      g.goal.z = uni(kReefFront, sp.zHi);
    }
    g.timer = uni(24, 44);
    g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
  }

  // The next place to hold; most moves lead to another monitor sooner or later.
  void pickLie(Group& g, const Species& sp) {
    const bool settled = g.home >= 0 && g.deep;  // the giant of the pool seldom leaves it
    int s = settled ? g.home : screenAt(g.centroid.x);
    if (uni(0, 1) < (settled ? 0.16 : 0.48)) s = uni(0, 1) < 0.55 ? quietScreen() : order_[static_cast<size_t>(uni(0, 2.999))];
    s = lured(s, g.sp);
    std::array<const Lie*, 30> local{};
    size_t n = 0;
    for (const auto& l : habitat_->lies) if (l.screen == s && l.deep == g.deep && n < local.size()) local[n++] = &l;
    if (n == 0) {
      g.goal.x = screenX_[static_cast<size_t>(s)] + uni(0.16, 0.84) * kScreens[static_cast<size_t>(s)].w;
      const auto [lo, hi] = band(g.goal.x);
      g.goal.y = lerp(lo, hi, uni(sp.fracLo, sp.fracHi));
      g.goal.z = uni(sp.zLo, sp.zHi);
      g.timer = uni(18, 34);
      g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
      return;
    }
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

  // Ammonites keep to their own waters and sink or rise there.
  void pickHover(Group& g, const Species& sp) {
    if (uni(0, 1) < 0.08) g.home = lured(quietScreen(), g.sp);
    const auto s = static_cast<size_t>(g.home);
    g.goal.x = screenX_[s] + uni(0.14, 0.86) * kScreens[s].w;
    const auto [lo, hi] = band(g.goal.x);
    g.goal.y = lerp(lo, hi, uni(sp.fracLo, sp.fracHi));
    g.goal.z = uni(sp.zLo, sp.zHi);
    g.timer = uni(24, 50);
  }

  void pickLedge(Group& g, const Species& sp) {
    if (g.home < 0 || g.home > 2 || uni(0, 1) < 0.06) g.home = lured(quietScreen(), g.sp);
    std::array<const Reef*, 9> local{};
    size_t n = 0;
    for (const auto& r : habitat_->reefs) if (r.screen == g.home && n < local.size()) local[n++] = &r;
    const double x0 = screenX_[static_cast<size_t>(g.home)];
    const double w = kScreens[static_cast<size_t>(g.home)].w;
    if (n > 0) {
      const Reef& r = *local[std::min(n - 1, static_cast<size_t>(uni(0, static_cast<double>(n))))];
      g.goal.x = x0 + clampd(r.cx + r.rx * uni(-1.1, 1.1), 80, w - 80);
    } else {
      g.goal.x = x0 + uni(80, w - 80);
    }
    const auto [lo, hi] = band(g.goal.x);
    g.goal.y = lerp(lo, hi, uni(sp.fracLo, sp.fracHi));
    // A sculpin mostly just hops to the next stone.
    if (river() && screenAt(g.centroid.x) == g.home && uni(0, 1) < 0.8)
      g.goal.x = clampd(g.centroid.x + uni(-190, 190), x0 + 80, x0 + w - 80);
    g.goal.z = uni(sp.zLo, sp.zHi);
    g.timer = uni(22, 50);
    g.turnBias = uni(0, 1) < 0.5 ? -1 : 1;
  }

  // --- food ------------------------------------------------------------------------------------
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

  // A feeder fish: startled little dashes, always away from the nearest big mouth.
  void swimFeeder(Pellet& p) {
    Vec3 flee;
    for (const auto& f : fish_) {
      const double dx = p.x - f.pos.x, dy = p.y - f.pos.y, d = std::max(1.0, std::hypot(dx, dy));
      if ((!raising() || f.sp != kPuffer) && d < 260) flee += Vec3{dx / d, dy / d, 0} * (1.0 - d / 260);
    }
    const double dash = std::max(0.0, std::sin(p.age * 1.9 + p.flutter));
    const double side = std::cos(p.flutter + 0.35 * p.age) >= 0 ? 1 : -1;
    const Vec3 want{side * (34 + 80 * dash) + flee.x * 170, 26 * std::sin(p.age * 1.3 + p.flutter * 2) + flee.y * 110, 0};
    p.vx += (want.x - p.vx) * ease(kStep, 0.22);
    p.vy += (want.y - p.vy) * ease(kStep, 0.30);
    p.x = clampd(p.x + p.vx * kStep, 4, kWorldW - 4);
    const auto [lo, hi] = band(p.x);
    p.y = clampd(p.y + p.vy * kStep, std::min(p.y, lo + 20), hi - 60);
  }

  void stepPellets() {
    // Krill is lighter than pellets: it sinks slowly and flutters widely.
    const double weight = iso() ? 33.0 : 52.0, sway = iso() ? 1.7 : 1.0;
    for (auto& p : pellets_) {
      p.age += kStep;
      const bool tall = kScreens[static_cast<size_t>(screenAt(p.x))].portrait;
      const double floor = std::min(tall ? 1880.0 : 1515.0, groundAt(p.x, p.z));
      if (p.y >= floor) {
        p.y = floor;
        p.rest += habitat_->abyss ? 60 : kStep;  // over the abyss it is simply gone
        continue;
      }
      if (river()) { driftInsect(p); continue; }
      if (p.food == static_cast<int>(Food::LiveFish)) { swimFeeder(p); continue; }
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
  // The snout sits 0.42 of it ahead of the centre.
  static double drawn(const Fish& f) { return f.size * depthScale(f.pos.z); }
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
      if (!is(fish_[i], kGrouper) || fish_[i].away > 0) continue;
      const double d = std::hypot(fish_[i].pos.x - x, fish_[i].pos.y - y);
      if (d < bestD) { bestD = d; best = static_cast<int>(i); }
    }
    if (dist) *dist = bestD;
    return best;
  }

  // --- the hook ----------------------------------------------------------------------------------
  // Where the line pulls at the fish: at the jaw, or where a foul hook has caught it.
  Vec3 hookPoint(const Fish& f) const {
    const Vec3 m = mouth(f), h = heading(f);
    const double len = drawn(f);
    if (rig_.hook == HookSpot::FoulDorsal) return m + (Vec3{f.pos.x, f.pos.y - 0.42 * spec(f).height * len, f.pos.z} - m) * rig_.snag;
    if (rig_.hook == HookSpot::FoulTail) return m + (Vec3{f.pos.x - h.x * 0.42 * len, f.pos.y - h.y * 0.42 * len, f.pos.z} - m) * rig_.snag;
    return m;
  }
  void setHook(HookOdds odds) {
    Rig& r = rig_;
    if (r.lure == Lure::MetalJig) {  // jerked past the fish it often catches flank or tail
      constexpr double kFoul = 0.18;
      const double foul = odds[5] + odds[6];
      for (size_t i = 0; i < odds.size(); ++i) odds[i] *= i < 5 ? (1 - kFoul) / (1 - foul) : kFoul / foul;
    }
    double roll = uni(0, 1);
    size_t k = 0;
    while (k + 1 < odds.size() && (roll -= odds[k]) >= 0) ++k;
    while (odds[k] <= 0) --k;
    r.hook = static_cast<HookSpot>(k + 1);
    r.hside = uni(0, 1) < 0.5 ? 1 : -1;
    r.hold = clampd(kHookFeel[k + 1].grip + uni(-0.03, 0.03), 0, 1);
    r.wear = 0;
    r.snag = 0;
    r.panic = 0;
  }
  // The unseen angler keeps a steady strain, so where the hook sits and how firm the flesh is there settle the
  // fight; r.fight is how long it takes to bring this fish in.
  static constexpr double kTearRate = 0.078, kSlipRate = 0.014, kWearRate = 0.055;
  void foresee() {
    Rig& r = rig_;
    setHook(kUnseen);
    const HookFeel& feel = kHookFeel[static_cast<size_t>(r.hook)];
    r.frail = uni(0.2, 1.4);
    const bool cut = kWearRate * feel.abrade * r.frail * r.fight >= 0.95;
    const bool out = r.hold - (kTearRate * feel.tear + kSlipRate * feel.slip) * r.frail * r.fight < 0.06;
    const bool snap = uni(0, 1) < (r.hook == HookSpot::Kannuki || r.hook == HookSpot::UpperJaw ? 0.20 : 0.06);
    r.fate = cut ? Rig::Fate::Cut : out ? Rig::Fate::Out : snap ? Rig::Fate::Snapped : Rig::Fate::Landed;
    r.landing = r.fate == Rig::Fate::Landed;
  }
  // One step of wear while the fish fights. Fate::None as long as it goes on.
  Rig::Fate strainHook() {
    using Fate = Rig::Fate;
    Rig& r = rig_;
    const HookFeel& feel = kHookFeel[static_cast<size_t>(r.hook)];
    const double shake = r.frail * (1.0 + 0.55 * std::sin(r.age * 4.6)) * kStep;
    r.hold = std::max(0.0, r.hold - (kTearRate * feel.tear + kSlipRate * feel.slip) * shake);
    r.wear += kWearRate * feel.abrade * shake;
    if (r.fate == Fate::Landed || r.fate == Fate::Snapped) {
      r.hold = std::max(r.hold, 0.05);
      return r.age >= r.dur ? r.fate : Fate::None;
    }
    if (r.hold <= 0) return Fate::Out;
    if (r.wear >= 1) return Fate::Cut;
    return r.age > r.dur + 3 ? r.fate : Fate::None;
  }

  // --- lures of the sea --------------------------------------------------------------------------
  // The water surface on a monitor; the sea has none in its pictures, so it is where the fish turn back.
  double filmOf(int s) const {
    const double film = habitat_->surface[static_cast<size_t>(s)];
    return film > 0 ? film : habitat_->top[static_cast<size_t>(s)];
  }
  double onScreenBottom(double x) const { return lerp(1534, 1920, tallness(x)); }
  double seabed(double x) const { return std::min(groundAt(x, kRigZ), onScreenBottom(x) - 34) - 6; }
  void dressRig() {
    Rig& r = rig_;
    r.dip = uni(12, 18);
    r.plunge = uni(110, 185);
    r.onFall = uni(0, 1) < 0.75;
    r.fy = filmOf(r.screen);
  }
  // The cone float rides the swell, nods while something mouths the bait, and shoots under when it is taken.
  void stepFloat() {
    using St = Rig::St;
    Rig& r = rig_;
    if (r.lure == Lure::Fukase) {
      if (r.st == St::Dropping || r.st == St::Dangling) r.bob = r.dip * r.panic;
      else if (r.st == St::Strike || r.st == St::Fighting) r.bob += (r.plunge - r.bob) * ease(kStep, 0.09);
      else r.bob += (0 - r.bob) * ease(kStep, 0.45);
    }
    r.fy = filmOf(r.screen) + 2.6 * std::sin(t_ * 1.9) + 1.3 * std::sin(t_ * 3.7 + 1.0) + r.bob;
  }
  bool reachesDown() const { return rig_.active() && !game_.on && (rig_.lure == Lure::IshidaiRig || rig_.lure == Lure::MetalJig); }
  void stepPitch() { rig_.pitch = std::fmod(rig_.pitch + kStep, Rig::kJerk + Rig::kFall); }
  void knock() {
    Rig& r = rig_;
    ++r.taps;
    r.tapAge = 0;
    moment(Moment::Kind::BaitPanic, r.x, r.y);
    if (r.lure == Lure::Fukase) moment(Moment::Kind::Ripple, r.x, r.fy);
  }
  // What the angler sees before the take: a live bait in terror, or a cautious mouth knocking. left: seconds until
  // the take if that is already settled, otherwise negative.
  void tease(double left) {
    constexpr double kGap = 0.62;
    Rig& r = rig_;
    r.tapAge += kStep;
    if (r.lure == Lure::LiveAji) {
      const Vec3 m = mouth(taker());
      const double d = std::hypot(m.x - r.x, m.y - r.y);
      r.panic += (smooth(460, 150, d) - r.panic) * ease(kStep, 0.22);
      if (r.panic > 0.30 && (r.alarm -= kStep) <= 0) {
        r.alarm = uni(1.2, 2.0);
        moment(Moment::Kind::BaitPanic, r.x, r.y);
      }
      return;
    }
    const int n = r.knocks();
    if (n == 0) return;
    if (left > 0 && left < n * kGap && static_cast<int>((n * kGap - left) / kGap) + 1 > r.taps && r.taps < n) knock();
    r.panic = r.lure == Lure::Fukase ? (r.tapAge < 0.5 ? std::pow(std::sin(kPi * r.tapAge / 0.5), 2.0) : 0.0)
                                     : (0.55 + 0.15 * r.taps) * std::exp(-r.tapAge / 0.16);
    if (r.panic < 0.001) r.panic = 0;
  }

  // Rolls a species by its liking for this lure, then takes one of its fish near the middle of a monitor.
  int pickLureTaker(Lure lure, int s) {
    const auto& all = habitat_->species;
    const auto wants = [&](const Species& sp) {
      const bool sits = sp.mode == kFlatfish || sp.habit == Habit::Crawler || (traits_[static_cast<size_t>(&sp - all.data())] & kPercher);
      return sits ? 0.0 : liking(lure, sp.key);  // whatever lies on the bottom leaves it to those who come swimming
    };
    double sum = 0;
    for (const auto& sp : all) sum += wants(sp);
    const Species* want = nullptr;
    double roll = uni(0, sum);
    for (const auto& sp : all) {
      const double q = wants(sp);
      if (q <= 0) continue;
      want = &sp;
      if ((roll -= q) < 0) break;
    }
    if (!want) return -1;
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double cx = screenX_[static_cast<size_t>(s)] + def.w * 0.5, cy = def.y + def.h * 0.55;
    int best = -1;
    double bestScore = 1e18;
    for (size_t i = 0; i < fish_.size(); ++i) {
      const Fish& f = fish_[i];
      if (&spec(f) != want || f.away > 0 || f.pos.x < 0 || f.pos.x > kWorldW) continue;
      const double score = (std::hypot(f.pos.x - cx, f.pos.y - cy) + (screenAt(f.pos.x) == s ? 0 : 700)) * uni(0.6, 1.4);
      if (score < bestScore) { bestScore = score; best = static_cast<int>(i); }
    }
    return best;
  }

  bool startRig() {
    switch (lure_) {
      case Lure::Aoriika: return lowerSquid();
      case Lure::DryFly: return castDryFly();
      case Lure::StreamerFly: return castStreamer();
      case Lure::LiveAji:
      case Lure::Fukase:
      case Lure::MetalJig:
      case Lure::IshidaiRig: return lowerBait(lure_);
      case Lure::None: break;
    }
    return false;
  }

  // Lets a bait or a jig down a cast's length away from a fish that likes it.
  bool lowerBait(Lure lure) {
    const int k = pickLureTaker(lure, uni(0, 1) < 0.55 ? 2 : 1);
    if (k < 0) return false;
    Fish& f = fish_[static_cast<size_t>(k)];
    if (baitBall_.raider == k) baitBall_.raidLeft = 0;
    const int s = screenAt(f.pos.x);
    const auto& def = kScreens[static_cast<size_t>(s)];
    const double x0 = screenX_[static_cast<size_t>(s)], lo = x0 + def.w * 0.20, hi = x0 + def.w * 0.80, gap = uni(320, 480);
    const bool left = f.pos.x - gap >= lo, right = f.pos.x + gap <= hi;
    rig_ = Rig{};
    Rig& r = rig_;
    r.lure = lure;
    r.screen = s;
    r.taker = k;
    r.tx = clampd(left && (!right || uni(0, 1) < 0.5) ? f.pos.x - gap : right ? f.pos.x + gap : uni(lo, hi), lo, hi);
    r.ty = def.y;
    r.x = r.tx;
    r.y = r.ty;
    r.bait = true;
    const double film = filmOf(s), bed = seabed(r.tx), y = f.pos.y;
    switch (lure) {
      case Lure::LiveAji: r.depth = clampd(y + uni(-60, 40), film + 190, bed - 150); break;
      case Lure::Fukase: r.depth = clampd(y + uni(-20, 60), film + 230, film + (def.portrait ? 800 : 560)); break;
      case Lure::MetalJig: r.depth = clampd(std::max(y + 160, lerp(film, bed, 0.72)), film + 400, bed - 24); break;
      case Lure::IshidaiRig: r.depth = bed - 18; break;
      default: r.depth = clampd(y + uni(-90, 60), film + 260, bed - 120); break;
    }
    enter(Rig::St::Dropping, lure == Lure::MetalJig ? 1.9 : lure == Lure::Fukase ? 2.3 : lure == Lure::LiveAji ? 2.6 : 3.2);
    dressRig();
    moment(Moment::Kind::Splash, r.tx, film);
    moment(Moment::Kind::Ripple, r.tx, film + 8);
    return true;
  }

  // Live horse mackerel, float tackle, metal jig and the bottom rig for parrot bass, until a fish is on.
  void stepBait() {
    using St = Rig::St;
    Rig& r = rig_;
    Fish& k = taker();
    if (r.st != St::Dropping && r.st != St::Dangling) return stepHooked(k);
    const bool down = r.st == St::Dangling;
    const double p = down ? 1.0 : clampd(r.age / r.dur, 0, 1), sink = 1.0 - std::pow(1.0 - p, 1.7);
    const double wx = clampd(current_.at(r.tx, r.y, t_).x, -40, 40);
    tease(-1);
    double x = r.tx, y = lerp(r.ty, r.depth, sink);
    switch (r.lure) {
      case Lure::LiveAji:  // tethered by the nose it swims its rounds, and bolts to and fro when it sees what is coming
        x += sink * (30 * std::sin(t_ * 0.8) + 20 * std::sin(t_ * 2.1 + 1) + 62 * r.panic * std::sin(t_ * 5.7) + 0.5 * wx);
        y += sink * (15 * std::sin(t_ * 1.1) + 28 * r.panic * std::sin(t_ * 7.9));
        r.tension = 0.20 + 0.40 * r.panic * std::abs(std::sin(t_ * 5.7));
        break;
      case Lure::Fukase:  // drifts with the chum on a loose line
        x += sink * (34 * std::sin(t_ * 0.5) + 0.9 * wx);
        y += sink * 6 * std::sin(t_ * 1.3);
        r.tension = 0.08 + 0.30 * r.panic;
        break;
      case Lure::MetalJig: {  // up in long jerks, a fluttering fall after each
        if (!down) { x += 12 * std::sin(r.age * 19); r.tension = 0.08; break; }
        stepPitch();
        const double u = clampd(r.pitch / Rig::kJerk, 0, 1), d = clampd((r.pitch - Rig::kJerk) / Rig::kFall, 0, 1);
        if (r.pitch < kStep * 0.999) r.climb = r.climb + 64 > r.depth - filmOf(r.screen) - 210 ? 0 : r.climb + 64;
        y = r.depth - r.climb - 118 * smooth(0, 1, u) + 54 * d;
        x += r.jerking() ? 6 * std::sin(t_ * 8) : 15 * std::sin(t_ * 20);
        r.tension = r.jerking() ? 0.35 + 0.25 * std::sin(kPi * u) : 0.08;
        break;
      }
      default:  // the sinker lies on the rock, only the tip of the line trembles
        x += 4 * std::sin(t_ * 1.1) * sink + 7 * r.panic * std::sin(t_ * 31);
        y -= 5 * r.panic;
        r.tension = 0.22 + 0.5 * r.panic;
    }
    r.phase = std::fmod(r.phase + kTau * (r.lure == Lure::LiveAji ? 2.0 + 5.0 * r.panic : r.lure == Lure::MetalJig && !r.jerking() ? 4.5 : 1.0) * kStep, kTau);
    r.x += (x - r.x) * ease(kStep, r.lure == Lure::MetalJig ? 0.05 : 0.14);
    r.y = down ? r.y + clampd(y - r.y, -420 * kStep, 340 * kStep) : y;
    if (!down) {
      if (p >= 1) enter(St::Dangling, uni(4.2, 6.6) * lerp(1.2, 0.8, zest()));
      return;
    }

    const Vec3 m = mouth(k), h = heading(k), to{r.x - m.x, r.y - m.y, 0};
    const double d = to.len(), facing = h.x * to.x + h.y * to.y;
    const bool ready = k.pos.z >= kFightZ && r.age >= r.dur && ((d < 240 && facing > 0.5 * d) || d < 80 || (r.age > r.dur + 7 && d < 460));
    bool take = ready;
    if (r.knocks() > 0) {  // it tries the bait first; once it has begun it goes through with it
      take = false;
      if ((ready || r.taps > 0) && (r.tapTimer -= kStep) <= 0) {
        r.tapTimer = uni(0.55, 0.78);
        if (r.taps == r.knocks()) take = true;
        else knock();
      }
    } else if (r.lure == Lure::MetalJig && r.onFall == r.jerking()) {
      take = false;
    }
    if (take) enter(St::Strike, 0.5);
    else if (r.age > 27) endRig();  // nobody bit: the angler reels in
  }

  // From the strike on every line of the sea works the same way.
  void stepHooked(Fish& k) {
    using St = Rig::St;
    Rig& r = rig_;
    switch (r.st) {
      case St::Strike:
        if (!r.bait && r.age >= r.dur) {
          enter(St::Fighting, r.fight);
          r.runTimer = 0;
          r.splashTimer = 0.35;
        } else if (r.bait && r.age > 5) {
          endRig();
        }
        break;
      case St::Fighting: {
        r.splashTimer -= kStep;
        if (r.splashTimer <= 0) {
          moment(Moment::Kind::Ripple, r.x, r.y);
          moment(Moment::Kind::Struggle, k.pos.x, k.pos.y);
          r.splashTimer = uni(0.75, 1.25);
        }
        const Rig::Fate fate = strainHook();
        if (fate == Rig::Fate::None) break;
        if (fate == Rig::Fate::Landed) { enter(St::Landed, 3.5); break; }
        r.sx = r.x; r.sy = r.y;
        moment(Moment::Kind::Ripple, r.x, r.y);
        moment(Moment::Kind::Struggle, k.pos.x, k.pos.y);
        if (fate == Rig::Fate::Out) {
          r.bait = true;  // the hook comes back empty, but it comes back
          moment(Moment::Kind::HookOut, r.x, r.y);
          enter(St::HookOut, 2.5);
        } else {
          r.tension = 1;
          enter(St::BrokeOff, 2.5);
        }
        break;
      }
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
      case St::BrokeOff:
      case St::HookOut: {
        // The slack end whips upward and flutters back to the angler.
        r.tension = r.age < 0.10 ? 1.0 : 0.0;
        const double up = 1.0 - std::exp(-r.age * 1.9);
        r.y = lerp(r.sy, r.ty + 30, up);
        r.x = lerp(r.sx, r.tx, up) + 46 * std::sin(r.age * 8.5) * std::exp(-r.age * 0.9);
        if (r.age >= r.dur) endRig();
        break;
      }
      default: break;
    }
  }

  // A hunter of open water has seen the bait. It passes it to and fro, ever nearer, before it makes up its mind.
  void shadowBait(size_t i) {
    Fish& f = fish_[i];
    const Rig& r = rig_;
    f.hold = 0;
    if (r.freed()) {  // off, and away from there
      const double side = f.pos.x >= r.sx ? 1 : -1, ahead = f.pos.x + side * 420;
      steer_[i] = Vec3{ahead < 0 || ahead > kWorldW ? -side : side, f.pos.y < 1000 ? 0.35 : 0.05, clampd((0.6 - f.pos.z) * 3, -0.5, 0.5)} * 3.0;
      f.urge = lerp(430, f.cruise, smooth(0.2, 2.3, r.age));
      f.agility = 2.4;
      return;
    }
    const auto& def = kScreens[static_cast<size_t>(r.screen)];
    const double x0 = screenX_[static_cast<size_t>(r.screen)], len = drawn(f);
    f.pos.z += clampd((r.z - f.pos.z) * 2.0, -0.16, 0.16) * kStep;
    const Vec3 m = mouth(f);
    Vec3 to{r.x - m.x, r.y - m.y, 0};
    const double d = to.len();
    if (r.st == Rig::St::Dangling && (r.age >= r.dur - 0.6 || r.taps > 0)) {
      f.urge = r.taps > 0 ? clampd(d * 1.1, 12, 130) : clampd(d * 1.3, 110, 340);
    } else {
      const double at = clampd(r.x + f.crawlDir * (250 + len * 0.4), x0 + 70, x0 + def.w - 70);
      if ((at - f.pos.x) * f.crawlDir < 90) f.crawlDir = -f.crawlDir;
      to = {at - f.pos.x, r.y + 60 - f.pos.y, 0};
      f.urge = d > 700 ? 340 : clampd(f.cruise * 1.2, 70, 260);
    }
    const double far = std::max(1.0, to.len());
    steer_[i] = Vec3{to.x / far, to.y / far * 1.15, 0} * 3.0;
    f.agility = 2.0;
  }

  bool lowerSquid() {
    if (nearestKue(0, 0) < 0) return lowerBait(Lure::Aoriika);  // no grouper lives here, or it has just been taken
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
    dressRig();
    moment(Moment::Kind::Splash, rig_.tx, rig_.ty);
    moment(Moment::Kind::Ripple, rig_.tx, rig_.ty + 24);
    return true;
  }

  void stepRig() {
    using St = Rig::St;
    for (auto& f : fish_) if (f.away > 0 && (f.away -= kStep) <= 0) returnFromSea(f);
    Rig& r = rig_;
    r.age += kStep;
    if (!r.active()) {
      rigTimer_ -= kStep;
      if (r.st == St::Cooldown && r.age >= r.dur) enter(St::Idle, 0);
      if (rigTimer_ <= 0 && !startRig()) rigTimer_ = 5;
      return;
    }
    stepFloat();
    if (r.fly()) return stepFly();
    if (r.lure != Lure::Aoriika) return stepBait();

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
        if (r.age >= r.dur && k.pos.z >= kFightZ && (ready || (r.age > 12 && d < 320))) enter(St::Strike, 0.5);
        else if (r.age > 25) endRig();  // nobody bit: the angler reels in
        break;
      }
      default: stepHooked(k);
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

  bool castDryFly() {
    int s = uni(0, 1) < 0.55 ? 2 : 1;
    const int k = pickTaker(s);
    if (k < 0) return false;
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
    rig_.z = kRigZ;
    rig_.bait = true;
    enter(Rig::St::Dropping, 1.7);
    dressRig();
    return true;
  }

  bool castStreamer() {
    const int k = pickTaker(uni(0, 1) < 0.6 ? 2 : 1);
    if (k < 0) return false;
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
    rig_.z = kRigZ;
    rig_.bait = true;
    enter(Rig::St::Dropping, 3.0);
    dressRig();
    return true;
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
          if (k.pos.z >= kFightZ && ((r.age >= r.dur && under) || (r.age > 7.5 && gap < 600))) enter(St::Strike, 0.5);
          else if (r.age > 13 || r.x < x0 + 40 || r.x > x1 - 40) endRig();  // refused: the angler picks it up
          break;
        }
        stripStreamer(x0, x1);
        // Predators commit when the prey falters, so the take always comes in a pause.
        const bool falters = r.strip <= 0 && r.sx < 45;
        if (falters && k.pos.z >= kFightZ && ((r.age >= r.dur && gap < 330) || (r.age > r.dur + 5 && gap < 620))) enter(St::Strike, 0.6);
        else if (r.age > 20) endRig();
        break;
      }
      case St::Strike:
        if (r.bait) {
          if (dry) drift();
          else { r.sx *= std::exp(-kStep * 8); r.y += 16 * kStep; }
        } else if (r.age >= r.dur) {
          enter(St::Fighting, r.fight);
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
        {
          const Rig::Fate fate = strainHook();
          if (fate == Rig::Fate::None) break;
          r.sx = r.x; r.sy = r.y;
          if (fate == Rig::Fate::Landed) { enter(St::Landed, 3.8); break; }
          if (fate == Rig::Fate::Out) moment(Kind::HookOut, r.x, r.y);
          enter(fate == Rig::Fate::Out ? St::HookOut : St::BrokeOff, 2.6);
        }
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
      case St::HookOut:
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
        r.fight = dry ? uni(4.5, 6.0) : uni(6.0, 7.0);
        foresee();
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
    rigTimer_ = nextCast();
  }

  // --- the fishing game ------------------------------------------------------------------------
  static constexpr double kCastTime = 0.70;   // until the lure is where the player wants it
  static constexpr double kFlight = 0.24;     // of which it spends this long in the air

  const Quarry* quarry(int sp) const {
    const std::string_view key = habitat_->species[static_cast<size_t>(sp)].key;
    for (const auto& q : kQuarry) if (q.habitat == habitat_->key && q.species == key) return &q;
    return nullptr;
  }
  // While somebody plays, most of what can be caught keeps to the player's monitor.
  int lured(int screen, int sp) { return game_.on && quarry(sp) && uni(0, 1) < 0.85 ? game_.screen : screen; }
  // A phone shows the middle of a monitor only, so goals there move away from its edges.
  void crowdIn(Group& g) const {
    const auto s = static_cast<size_t>(game_.screen);
    if (screenAt(g.goal.x) != game_.screen || !quarry(g.sp)) return;
    const double mid = screenX_[s] + kScreens[s].w * 0.46;
    g.goal.x = mid + (g.goal.x - mid) * 0.74;
  }
  // Calls the fish over from the other monitors.
  void gather() {
    for (auto& g : groups_) if (quarry(g.sp)) g.timer = 0;
    for (auto& f : fish_)
      if (f.away <= 0 && quarry(f.sp) && spec(f).habit != Habit::Drifter && screenAt(f.pos.x) != game_.screen) f.transit = true;
  }

  void turn(Game::St st) {
    Game& g = game_;
    g.st = st;
    g.age = 0;
    if (st != Game::St::Fighting) { g.reeling = g.running = false; g.tension = 0; }
    if (st != Game::St::Bite) g.bite = 0;
    if (st == Game::St::Idle || st == Game::St::Casting) {
      g.progress = 0;
      g.stamina = 1;
      g.quarry = nullptr;
      g.name = {};
      g.cm = g.kg = 0;
      g.rank = 0;
      g.record = false;
      g.hook = HookSpot::None;
      g.hside = 1;
      g.hold = 1;
      g.wear = 0;
      g.why = {};
    }
  }
  // Takes the line out of the water, whatever hangs on it, and lets the fish be a fish again.
  void dropLine() {
    if (rig_.taker >= 0) {
      Fish& f = taker();
      f.urge = 0;
      f.agility = 1;
      f.speed = std::min(f.speed, f.cruise * 1.6);
      if (game_.on) f.wary = t_ + 14;
    }
    if (game_.spooked >= 0) {
      Fish& f = fish_[static_cast<size_t>(game_.spooked)];
      f.urge = 0;
      f.agility = 1;
      game_.spooked = -1;
    }
    rig_ = Rig{};
  }
  void bolt() {
    game_.spooked = rig_.taker;
    game_.spook = 1.8;
    if (rig_.taker < 0) return;
    Fish& f = taker();
    f.wary = t_ + 14;
    groups_[static_cast<size_t>(f.group)].timer = 0;
    rig_.taker = -1;
  }

  // The fish that will come to a lure at this point: near ones first, and rather one that likes it.
  int gameTaker(double x, double y) {
    int best = -1;
    double bestScore = 1e18;
    for (size_t i = 0; i < fish_.size(); ++i) {
      const Fish& f = fish_[i];
      const Quarry* q = quarry(f.sp);
      if (!q || f.away > 0) continue;
      const double d = std::hypot(f.pos.x - x, f.pos.y - y);
      const double fancy = lure_ == Lure::None || rig_.fly() ? 1.0 : 0.45 + liking(lure_, q->species);  // the right bait for the fish
      double score = (90 + d) / (q->eager * fancy) * (d < 220 ? 1.0 : uni(0.55, 1.6));
      if (screenAt(f.pos.x) != game_.screen) score += 2500;
      if (f.wary > t_) score += 1800;
      if (score < bestScore) { bestScore = score; best = static_cast<int>(i); }
    }
    return best;
  }

  // Length, weight and rank of the fish on the hook, from the size it is drawn at.
  void measure(const Fish& f) {
    Game& g = game_;
    const auto& sp = spec(f);
    const Quarry& q = *g.quarry;
    const double u = clampd(0.10 + 0.68 * f.maturity + 0.14 * gauss(), 0, 1);
    g.name = stageName(sp.key, sp.name, f.maturity);
    g.cm = std::round(lerp(q.cmLo, q.cmHi, u) * 10) / 10;
    g.kg = std::max(0.01, std::round(q.stout * g.cm * g.cm * g.cm / 1e5 * uni(0.93, 1.08) * 100) / 100);
    g.rank = u < 0.28 ? 0 : u < 0.52 ? 1 : u < 0.74 ? 2 : u < 0.92 ? 3 : 4;
    g.record = log_.beats(q.species, g.cm);
  }
  void land() {
    Game& g = game_;
    g.progress = 1;
    g.record = log_.beats(g.quarry->species, g.cm);
    const auto since = std::chrono::system_clock::now().time_since_epoch();
    log_.add({g.quarry->species, g.name, g.cm, g.kg, g.rank, g.record,
              static_cast<double>(std::chrono::duration_cast<std::chrono::seconds>(since).count())},
             spec(taker()).name);
    if (g.hook == HookSpot::Kannuki) g.why = "kannuki";  // the corner of the jaw never let go
    saveDue_ = true;
    enter(Rig::St::Landed, 1e9);
    turn(Game::St::Landed);
    moment(Moment::Kind::Splash, rig_.x, g.sink + 10);
    moment(Moment::Kind::Ripple, rig_.x, rig_.y);
  }
  void restoreRecords(const Json& r) {
    CatchLog log;
    // Names point into the species tables, so only animals that still exist come back.
    const auto known = [](std::string_view key) -> std::pair<std::string_view, std::string_view> {
      for (const auto& h : kHabitats)
        for (const auto& sp : h.species)
          if (key == sp.key)
            for (const auto& q : kQuarry) if (q.species == key) return {q.species, sp.name};
      return {};
    };
    const auto rank = [](std::string_view v) {
      const auto it = std::find(kRanks.begin(), kRanks.end(), v);
      return it == kRanks.end() ? 0 : static_cast<int>(it - kRanks.begin());
    };
    long long counted = 0;
    if (const Json* all = r.get("records"); all && all->type == Json::T::Obj) {
      for (const auto& [key, b] : all->obj) {
        const auto [species, name] = known(key);
        if (species.empty() || log.find(species)) continue;
        const int count = static_cast<int>(clampd(b.number("count", 0), 0, 1e6));
        if (count < 1) continue;
        log.best.push_back({species, name, count, clampd(b.number("best_cm", 0), 0, 1e4), clampd(b.number("best_kg", 0), 0, 1e5), rank(b.text("best_rank"))});
        counted += count;
      }
    }
    if (const Json* list = r.get("recent_catches"); list && list->type == Json::T::Arr) {
      for (const auto& c : list->arr) {
        const auto [species, name] = known(c.text("species"));
        if (species.empty() || log.recent.size() >= CatchLog::kKept) continue;
        const Json* rec = c.get("is_record");
        log.recent.push_back({species, name, clampd(c.number("cm", 0), 0, 1e4), clampd(c.number("kg", 0), 0, 1e5), rank(c.text("rank")),
                              rec && rec->type == Json::T::Bool && rec->num > 0, clampd(c.number("at", 0), 0, 1e12)});
      }
    }
    log.total = counted;
    log_ = std::move(log);
  }

  void stepGame() {
    using St = Game::St;
    using Kind = Moment::Kind;
    Game& g = game_;
    Rig& r = rig_;
    for (auto& f : fish_) if (f.away > 0 && (f.away -= kStep) <= 0) returnFromSea(f);
    g.age += kStep;
    r.age += kStep;
    if (!settling_ && (g.unattended += kStep) > kUnattended) return setGame(false, g.screen, false);
    if (g.spooked >= 0) {
      Fish& f = fish_[static_cast<size_t>(g.spooked)];
      g.spook -= kStep;
      f.urge = g.spook > 0 ? lerp(f.cruise, 380, smooth(0, 1.2, g.spook)) : 0;
      f.agility = g.spook > 0 ? 2.2 : 1;
      if (g.spook <= 0) g.spooked = -1;
    }
    const auto s = static_cast<size_t>(g.screen);
    const double x0 = screenX_[s];
    r.phase = std::fmod(r.phase + kTau * (r.lure == Lure::Aoriika ? 2.2 : r.lure == Lure::LiveAji ? 2.0 + 5.0 * r.panic : 0.9) * kStep, kTau);
    if (r.active()) stepFloat();

    switch (g.st) {
      case St::Idle: return;
      case St::Casting: {
        g.sinceCast += kStep;
        r.tension = 0.12;
        const double hx = x0 + g.hx;
        if (g.age < kFlight) {
          r.x = lerp(r.tx, hx, g.age / kFlight);
          r.y = lerp(r.ty - 10, g.sink, g.age / kFlight);
          return;
        }
        if (!r.breached) {
          r.breached = true;
          moment(r.fly() && river() ? Kind::FlyCast : Kind::Splash, hx, g.sink + 4);
          moment(Kind::Ripple, hx, g.hy);
        }
        const double p = clampd((g.age - kFlight) / (kCastTime - kFlight), 0, 1);
        r.x = hx;
        r.y = lerp(g.sink, g.hy, 1.0 - std::pow(1.0 - p, 1.8));
        if (p < 1) return;
        enter(Rig::St::Dangling, 1e9);
        return turn(St::Waiting);
      }
      case St::Waiting: {
        g.sinceCast += kStep;
        r.tension = 0.20 + 0.06 * std::sin(r.phase);
        // Twitches in place: it has to stay where the player put it.
        const double tug = r.lure == Lure::Aoriika ? 1.0 : r.lure == Lure::IshidaiRig ? 0.15 : 0.6;
        double dx = tug * (9 * std::sin(t_ * 1.7) + 5 * std::sin(r.phase)), dy = tug * (7 * std::sin(t_ * 1.3 + 1) + 3 * std::cos(r.phase));
        tease(g.biteAt - g.sinceCast);
        if (r.lure == Lure::LiveAji) {
          dx += 9 * r.panic * std::sin(t_ * 9.1);
          dy += 7 * r.panic * std::sin(t_ * 12.7);
        } else if (r.lure == Lure::MetalJig) {
          stepPitch();
          dy = r.jerking() ? 12 - 32 * smooth(0, Rig::kJerk, r.pitch) : -20 + 32 * (r.pitch - Rig::kJerk) / Rig::kFall;
          r.tension = r.jerking() ? 0.42 : 0.10;
        }
        r.x += (x0 + g.hx + dx - r.x) * ease(kStep, 0.15);
        r.y += (g.hy + dy - r.y) * ease(kStep, r.lure == Lure::MetalJig ? 0.06 : 0.15);
        if (g.sinceCast < g.biteAt) return;
        const Vec3 m = mouth(taker());
        const double gap = std::hypot(r.x - m.x, r.y - m.y);
        if (taker().pos.z < kFightZ && g.sinceCast < 12) return;  // still on its way from behind the rocks
        if (gap > 16 && (g.sinceCast < 6.0 || (gap > 120 && g.sinceCast < 12))) return;
        if (r.lure == Lure::MetalJig && r.onFall == r.jerking() && g.sinceCast < 6.0) return;  // mostly taken while it flutters
        r.bait = false;
        enter(Rig::St::Strike, kBiteWindow);
        turn(St::Bite);
        g.bite = kBiteWindow;
        g.splashTimer = 0.4;
        moment(Kind::Ripple, r.x, r.y);
        return moment(Kind::Struggle, r.x, r.y);
      }
      case St::Bite:
        r.tension = 0.62 + 0.25 * std::sin(g.age * 19);  // the rod tip knocks
        if ((g.splashTimer -= kStep) <= 0) { g.splashTimer = 0.5; moment(Kind::Ripple, r.x, r.y); }
        if ((g.bite -= kStep) > 0) return;
        return spit(St::Miss);
      case St::Fighting: return strain();
      case St::Landed:
        r.tension = 0.7;
        if (g.age > 30) { dropLine(); turn(St::Idle); }  // let go of even without the player's word
        return;
      case St::BrokeOff: {
        r.tension = g.age < 0.10 ? 1.0 : 0.0;
        const double up = 1.0 - std::exp(-g.age * 1.9);
        r.y = lerp(r.sy, r.ty + 30, up);
        r.x = lerp(r.sx, r.tx, up) + 46 * std::sin(g.age * 8.5) * std::exp(-g.age * 0.9);
        break;
      }
      case St::HookOut:
      case St::Escaped:
      case St::Miss: {  // the lure comes back up by itself
        r.tension = 0.25;
        const double up = smooth(0.1, 0.9, g.age);
        r.y = lerp(r.sy, r.ty - 60, up);
        r.x = lerp(r.sx, r.tx, up);
        if (g.age > 0.95 && r.active()) rig_ = Rig{};
        break;
      }
    }
    if (g.age > 2.0) { rig_ = Rig{}; turn(St::Idle); }
  }
  // The fish is off, the lure is still on the line.
  void spit(Game::St why) {
    Rig& r = rig_;
    bolt();
    r.bait = true;
    r.sx = r.x;
    r.sy = r.y;
    enter(why == Game::St::HookOut ? Rig::St::HookOut : Rig::St::Dangling, 1e9);
    r.panic = 0;
    turn(why);
  }

  // Tension, tiredness and distance while a fish is on.
  void strain() {
    Game& g = game_;
    Rig& r = rig_;
    const HookFeel& feel = kHookFeel[static_cast<size_t>(g.hook)];
    const double grit = g.quarry->grit, pullOfDrag = lerp(0.72, 1.35, (g.drag - 0.25) / 0.70);
    // On a slack line it feels no pull, and so has nothing to run from.
    if (g.slack <= 0 && (g.runTimer -= kStep) <= 0) {
      g.running = !g.running;
      if (g.running) {
        g.side = uni(0, 1) < 0.75 ? -g.side : g.side;
        moment(Moment::Kind::DragRun, r.x, r.y, grit > 0.6);
      }
      g.runTimer = g.running ? uni(0.9, 1.7) * lerp(0.65, 1.25, g.stamina) * lerp(0.8, 1.2, grit)
                             : uni(1.5, 2.8) * lerp(1.5, 1.0, g.stamina) * lerp(1.15, 0.9, grit);
    }
    g.stamina = std::max(0.12, g.stamina - kStep * (0.012 + (g.reeling ? 0.030 : 0) + (g.running ? 0.035 * pullOfDrag : 0)) * lerp(1.4, 0.8, grit));

    if (g.reeling) {
      const double rate = 0.118 * lerp(0.80, 1.20, (g.drag - 0.25) / 0.70) * lerp(1.0, 0.56, grit) * lerp(1.35, 1.0, g.stamina);
      g.progress += rate * (g.running ? 0.22 : 1.0) / lerp(1.0, feel.pull, 0.5) * kStep;  // sideways or backwards it comes in badly
      if (g.running) g.tension += lerp(0.38, 0.72, grit) * feel.pull * pullOfDrag * lerp(0.75, 1.0, g.stamina) * kStep;
      else g.tension += (clampd(0.42 + 0.20 * grit + 0.22 * (g.drag - 0.55), 0.2, 0.85) - g.tension) * ease(kStep, 0.75);
    } else if (g.running) {
      // The drag gives line: tighter means less line lost, but a harder pull on it.
      g.tension += (lerp(0.26, 0.78, (g.drag - 0.25) / 0.70) * lerp(0.75, 1.1, grit) * lerp(1.0, feel.pull, 0.35) - g.tension) * ease(kStep, 0.55);
      g.progress -= lerp(0.030, 0.075, grit) * (1.25 - g.drag) * lerp(0.4, 1.0, g.stamina) * kStep;
    } else {
      g.tension -= 0.34 * kStep;
      g.progress -= 0.006 * kStep;
    }
    g.tension = clampd(g.tension, 0, 1);
    g.progress = clampd(g.progress, 0.05, 1);
    g.taut = g.tension >= 1.0 ? g.taut + kStep : 0;
    g.slack = g.tension <= 0.04 && !g.reeling ? g.slack + kStep : 0;
    r.tension = 0.42 + 0.58 * g.tension;

    // The hook works loose on a slack line, tears out under too much load, and the fish shakes its head at it.
    // Deep in the throat it holds, but there the teeth saw at the leader.
    const double load = std::max(0.0, g.tension - 0.62) / 0.38;
    const double shake = g.running ? 1.0 : (0.35 + 0.45 * std::pow(std::sin(g.age * 2.1), 2.0)) * g.stamina;
    const double loose = g.reeling ? 0 : 1.0 - smooth(0.02, 0.14, g.tension);
    g.hold = std::max(0.0, g.hold - kStep * (feel.tear * (0.10 * std::pow(load, 1.3) + 0.028 * shake) + feel.slip * 0.11 * loose));
    g.wear += kStep * 0.045 * feel.abrade * g.tension * (g.running ? 1.4 : 1.0);
    r.hold = g.hold;

    if ((g.splashTimer -= kStep) <= 0) {
      g.splashTimer = g.running ? uni(0.45, 0.8) : uni(0.9, 1.5);
      moment(Moment::Kind::Struggle, r.x, r.y);
      if (r.y < g.sink + 260) moment(Moment::Kind::Ripple, r.x, r.y);
    }
    if (g.progress >= 1.0) return land();
    if (g.hold <= 0) {
      moment(Moment::Kind::HookOut, r.x, r.y);
      g.why = "hook_out";
      return spit(Game::St::HookOut);
    }
    if (g.taut > kSnapAfter || g.wear >= 1) {
      g.why = g.wear >= 1 ? "teeth_cut" : "line_snap";
      r.sx = r.x;
      r.sy = r.y;
      moment(Moment::Kind::Ripple, r.x, r.y);
      moment(Moment::Kind::Struggle, r.x, r.y);
      bolt();
      enter(Rig::St::BrokeOff, 2.0);
      return turn(Game::St::BrokeOff);
    }
    if (g.slack > kSlipAfter) spit(Game::St::Escaped);
  }

  // Moves the fish the game is about: it comes to the lure, takes it, fights and is held up to be admired.
  void playGame(size_t i) {
    using St = Game::St;
    Fish& f = fish_[i];
    const Game& g = game_;
    const Rig& r = rig_;
    const auto& sp = spec(f);
    const auto s = static_cast<size_t>(g.screen);
    const auto& def = kScreens[s];
    const double x0 = screenX_[s], len = drawn(f), facing = std::cos(f.yaw) >= 0 ? 1 : -1;
    const auto yawTo = [](double side) { return side >= 0 ? 0.0 : kPi; };
    double wantYaw = yawTo(facing), rate = 3.4, wantPitch = 0, shake = 0, beat = 0, tau = 0.25;
    Vec3 want, vel = f.vel;

    if (g.st == St::Waiting) {
      const Vec3 m = mouth(f);
      const Vec3 to{r.x - m.x, r.y - m.y, 0};
      const double left = g.biteAt - g.sinceCast, d = to.len();
      if (left > 0.28) {
        // Closes in from its own side and stops short, nose to the lure.
        const double side = std::abs(f.pos.x - r.x) > len * 0.3 ? (f.pos.x < r.x ? 1 : -1) : facing;
        const double hold = lerp(150, 46, smooth(2.2, 0.4, left)) + len * 0.40;
        const Vec3 way{r.x - side * hold - f.pos.x, r.y + 8 - f.pos.y, 0};
        const double far = way.len(), top = clampd(far / std::max(0.35, left - 0.5) * 1.5, 150, 1000);
        want = way.unit() * std::min(top, far * 2.6);
        wantYaw = yawTo(std::abs(way.x) > 190 ? way.x : side);
        rate = 4.6;
        if (std::cos(wantYaw) * facing < 0) want.x *= 0.35;  // it has to turn before it can swim the other way
        wantPitch = clampd(std::atan2(-want.y, std::abs(want.x) + 70), -0.6, 0.6);
      } else {
        want = to.unit() * std::min(1150.0, 260 + d * 6.0);
        if (std::abs(to.x) > 30) wantYaw = yawTo(to.x);
        wantPitch = clampd(std::atan2(-to.y, std::abs(to.x) + 40), -0.8, 0.9);
        rate = 7;
        tau = 0.07;
        beat = 4.2;
      }
    } else if (g.st == St::Bite) {
      // Mouths the lure and tugs at it.
      const double tug = std::sin(g.age * 9.5);
      want = {-facing * 55 * tug, 26 + 34 * std::sin(g.age * 6.1), 0};
      wantPitch = -0.12 + 0.12 * tug;
      shake = 0.45;
      beat = 2.6;
      tau = 0.12;
    } else if (g.st == St::Fighting) {
      // Progress is distance: from where it took the lure up to the angler.
      const double up = g.sink + (def.portrait ? 170 : 130) + f.size * 0.16;
      const double deep = clampd(std::max(g.strikeY, up + 160) + 240 * (1 - g.progress), up + 60, def.portrait ? 1560 : 1330);
      const double wide = def.w * (def.portrait ? 0.24 : 0.27) * (1.0 - 0.72 * g.progress);
      const double middle = x0 + lerp(g.hx, def.w * 0.46, smooth(0.15, 0.8, g.progress));
      const double lunge = g.running ? 1.0 : 0.30;
      const Vec3 at{clampd(middle + g.side * wide * lunge, x0 + def.w * 0.17, x0 + def.w * 0.80),
                    lerp(deep, up, smooth(0.0, 1.0, g.progress)) + (g.running ? 90 * g.stamina : 0) + 22 * std::sin(g.age * 2.3), 0};
      const Vec3 way{at.x - f.pos.x, at.y - f.pos.y, 0};
      const double brute = kHookFeel[static_cast<size_t>(g.hook)].pull;
      const double power = g.running ? lerp(300, 470, g.quarry->grit) * lerp(0.6, 1.0, g.stamina) * lerp(1.0, brute, 0.5) : g.reeling ? 210 : 120;
      want = way.unit() * std::min(power, way.len() * 3.0);
      const double pullX = g.running ? static_cast<double>(g.side) : r.tx - f.pos.x;  // runs away, or is led by the line
      if (g.hook == HookSpot::FoulTail && !g.running) wantYaw = yawTo(f.pos.x - r.tx);  // dragged in tail first
      else if (std::abs(way.x) > 60) wantYaw = yawTo(way.x);
      else if (std::abs(pullX) > 90 || g.running) wantYaw = yawTo(pullX);
      wantPitch = g.running ? clampd(std::atan2(-want.y, std::abs(want.x) + 80), -0.7, 0.4) : g.reeling ? 0.42 : 0.12;
      shake = g.running ? 0.75 : 0.35 + 0.45 * std::pow(std::sin(g.age * 2.1), 2.0) * g.stamina;
      rate = lerp(5.2, 3.2, g.quarry->grit);
      beat = g.running ? pull().beat : lerp(1.4, 2.6, g.stamina);
      tau = 0.14;
    } else {
      // Landed: turned sideways, high in the picture, gills working.
      const Vec3 way{x0 + def.w * 0.46 - f.pos.x, def.y + def.h * (def.portrait ? 0.31 : 0.40) + 8 * std::sin(g.age * 1.6) - f.pos.y, 0};
      want = way.unit() * std::min(260.0, way.len() * 2.0);
      wantPitch = 0.10 + 0.05 * std::sin(g.age * 1.1);
      shake = 0.5 * std::exp(-g.age * 1.1);
      beat = 1.2;
      tau = 0.30;
    }
    vel += (want - vel) * ease(kStep, tau);
    vel.z = 0;
    f.speed = clampd(vel.len(), 30, 700);
    if (beat <= 0) beat = clampd(f.speed / (sp.stride * f.size), std::max(0.5, sp.idleBeat), 4.2);
    propel(f, vel, wantYaw, rate, wantPitch, shake, beat);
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
    if (spec(f).habit != Habit::Lair) return;  // it swims after its shoal
    pickLair(g, spec(f));
    g.timer = 60;
  }

  // The grouper has noticed the squid: it turns, closes in, holds, and only then commits.
  void stalk(size_t i) {
    Fish& f = fish_[i];
    const Rig& r = rig_;
    if (r.freed()) {  // free again: straight home, fast
      const Lair& l = r.screen == 2 ? kLairs[5] : r.screen == 1 ? kLairs[3] : kLairs[0];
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
    f.pos.z += clampd((r.z - f.pos.z) * 2.0, -0.16, 0.16) * kStep;  // out from behind the rocks, whatever it faces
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
        kTaimen{1.0, 1.8, 230, 460, 370, 3.4, 2.9}, kYellowtail{1.0, 1.9, 260, 480, 350, 3.6, 3.8},
        kGure{0.6, 1.2, 160, 380, 295, 5.0, 4.2}, kIshidai{0.8, 1.5, 180, 350, 275, 4.2, 3.6};
    switch (rig_.lure) {
      case Lure::DryFly: return kTrout;
      case Lure::StreamerFly: return kTaimen;
      case Lure::Fukase: return kGure;
      case Lure::IshidaiRig: return kIshidai;
      case Lure::LiveAji:
      case Lure::MetalJig: return rig_.taker >= 0 && spec(fish_[static_cast<size_t>(rig_.taker)]).habit == Habit::Lair ? kGrouper : kYellowtail;
      case Lure::Aoriika:
      case Lure::None: break;
    }
    return kGrouper;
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
          r.fight = uni(5.5, 7.5);
          foresee();
          if (r.lure == Lure::LiveAji || r.lure == Lure::MetalJig) moment(Moment::Kind::DragRun, r.x, r.y, f.size > 170);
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
        if (!r.fly() && r.age > 0.5) moment(Moment::Kind::DragRun, r.x, r.y, f.size > 170);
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
      const double power = style.power * lerp(1.0, kHookFeel[static_cast<size_t>(r.hook)].pull, 0.7) * (0.72 + 0.42 * std::sin(r.age * 4.3)) * lerp(1.0, 0.72, r.landing ? p : 0);
      f.speed += (power - f.speed) * ease(kStep, 0.16);
      const Vec3 h = heading(f);
      const Vec3 m = hookPoint(f);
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
    const double xl = x0 + f.size * 0.42, xr = x0 + def.w - f.size * 0.42;
    const double yb = std::max(band(f.pos.x).second - 20, reachesDown() ? seabed(f.pos.x) - 10 : 0.0);
    f.pos.x += vel.x * kStep;
    if (r.fly()) f.pos.x = clampd(f.pos.x, -f.size * 0.6, kWorldW + f.size * 0.6);
    if (!r.fly() || r.on()) f.pos.x = clampd(f.pos.x, std::min(xl, old.x + 160 * kStep), std::max(xr, old.x - 160 * kStep));
    f.pos.y = std::min(f.pos.y + vel.y * kStep, std::max(yb, old.y - 60 * kStep));
    if (r.fly()) f.pos.y = std::max(f.pos.y, std::min(habitat_->surface[s] + 14, old.y + 200 * kStep));
    // Everything about the fight happens in front of the rocks, clear to see.
    const double haste = r.on() ? 0.60 : 0.35;
    f.pos.z += clampd((kRigZ - f.pos.z) * 4.0, -haste, haste) * kStep;
    f.vel = {(f.pos.x - old.x) / kStep, (f.pos.y - old.y) / kStep, 0};
    if (r.on()) {
      r.snag += (1 - r.snag) * ease(kStep, 0.10);
      const Vec3 m = hookPoint(f);
      r.x = m.x; r.y = m.y; r.z = f.pos.z;
    }
  }

  // --- tide and hunger ---------------------------------------------------------------------------
  void stepTide() {
    if (!settling_) {
      tidePhase_ = std::fmod(tidePhase_ + kStep / kTidePeriod, 1.0);
      surgeAge_ += kStep;
      if (habitat_->surf && (surgeTimer_ -= kStep) <= 0) {  // the next set of big waves
        surgeTimer_ = uni(14, 22);
        surgeAge_ = 0;
        surgePeak_ = uni(0.62, 0.84);
        ++surges_;
      }
    }
    const Tide w = tide();
    act_ = w.act;
    white_ = w.sarashi;
  }

  void stepChase() {
    Chase& c = chase_;
    c.scatter = std::max(0.0, c.scatter - kStep);
    c.timer -= kStep;
    c.since += kStep;
    if (c.pred < 0) {
      if (c.timer <= 0 && !beginChase()) c.timer = 1.5;
      return;
    }
    Fish& p = fish_[static_cast<size_t>(c.pred)];
    const Fish& q = fish_[static_cast<size_t>(c.prey)];
    if (p.away > 0 || c.pred == rig_.taker || c.pred == game_.spooked) return endChase();
    c.age += kStep;
    if (c.lunge >= 0) {
      if ((c.lunge += kStep) >= Chase::kSnap) endChase();
      return;
    }
    const Vec3 m = mouth(p);
    const double d = std::hypot(q.pos.x - m.x, q.pos.y - m.y);
    if ((d < 70 + 0.24 * drawn(p) && c.since > 11) || ((c.age > 4.5 || (c.since > 18.5 && c.since < 30)) && d < 400)) {
      c.lunge = c.since = 0;
      c.at = q.pos;
      c.scatter = 1.7;
      c.timer = lerp(15.4, 10.2, zest()) + uni(-0.4, 0.6);  // the run-up takes a while too
      p.jawAge = 0;
      if (std::abs(q.pos.x - m.x) > 20) p.crawlDir = q.pos.x > m.x ? 1 : -1;
      moment(Moment::Kind::Predation, q.pos.x, q.pos.y, p.size > 170);
    } else if (c.age > 6.5) {  // outswum
      endChase();
      c.timer = 1.0;
    }
  }
  bool beginChase() {
    Chase& c = chase_;
    double best = 1e18;
    for (size_t i = 0; i < fish_.size(); ++i) {
      const Fish& p = fish_[i];
      const int pi = static_cast<int>(i);
      if (!is(p, kHunter) || p.away > 0 || p.transit || pi == rig_.taker || pi == baitBall_.raider || pi == game_.spooked) continue;
      if (p.pos.x < 60 || p.pos.x > kWorldW - 60) continue;
      for (size_t k = 0; k < fish_.size(); ++k) {
        const Fish& q = fish_[k];
        if (!is(q, kSmallFry) || q.away > 0 || q.size > p.size * 0.62 || static_cast<int>(k) == rig_.taker) continue;
        const double d = std::hypot(q.pos.x - p.pos.x, q.pos.y - p.pos.y);
        if (d < 120 || d > 1300) continue;
        const double score = (d + 500 * std::abs(q.pos.z - p.pos.z)) * uni(0.75, 1.3);
        if (score < best) { best = score; c.pred = pi; c.prey = static_cast<int>(k); }
      }
    }
    if (best > 1e17) return false;
    c.age = 0;
    c.lunge = -1;
    c.size = fish_[static_cast<size_t>(c.pred)].size;
    return true;
  }
  void endChase() {
    if (chase_.pred >= 0 && chase_.pred != rig_.taker && chase_.pred != game_.spooked) {
      Fish& p = fish_[static_cast<size_t>(chase_.pred)];
      p.urge = 0;
      p.agility = 1;
    }
    chase_.pred = chase_.prey = -1;
    chase_.lunge = -1;
  }
  // The predator's own course while it is after something.
  void runDown(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const Chase& c = chase_;
    const Fish& q = fish_[static_cast<size_t>(c.prey)];
    const Vec3 at = c.lunge < 0 ? q.pos + Vec3{q.vel.x * 0.2, q.vel.y * 0.2, 0} : c.at + heading(f) * 160;
    const Vec3 dir = Vec3{at.x - f.pos.x, at.y - f.pos.y, 0}.unit();
    Vec3 go{dir.x * 3.6, dir.y * 3.2, clampd((clampd(c.lunge < 0 ? q.pos.z : c.at.z, sp.zLo, sp.zHi) - f.pos.z) * 5.0, -1.2, 1.2)};
    const auto [lo, hi] = band(f.pos.x);
    const double half = f.size * sp.height * 0.5;
    if (f.pos.y < lo + half + 16) go.y += 2.4;
    if (f.pos.y > std::min(hi - half - 16, lowest(f, f.pos.x))) go.y -= 2.4;
    f.hold = 0;
    f.urge = c.lunge < 0 ? clampd(f.cruise * 2.3, 200, 440) : clampd(f.cruise * 3.2, 420, 620);
    f.agility = 2.3;
    hunting_[i] = 1.0;
    steer_[i] = steer_[i] * 0.25 + go;
  }
  // Small fry burst away from a snapping mouth. Returns how much this one is taken by it, 0 .. 1.
  double scatterFrom(const Fish& f, Vec3& D) const {
    constexpr double kReach = 340;
    if (chase_.scatter <= 0 || f.size > chase_.size * 0.62) return 0;
    const double dx = f.pos.x - chase_.at.x, dy = f.pos.y - chase_.at.y, d = std::max(1.0, std::hypot(dx, dy));
    if (d > kReach) return 0;
    const double near = std::sqrt(1.0 - d / kReach) * smooth(0, 0.8, chase_.scatter);
    D = D * (1.0 - 0.65 * near) + Vec3{dx / d, dy / d * 0.9, f.pos.z > chase_.at.z ? 0.35 : -0.35} * (5.4 * near);
    return near;
  }

  // --- mouths ------------------------------------------------------------------------------------
  // How far the fish on this line has its mouth open.
  double gape(const Fish& f) const {
    using St = Rig::St;
    const Rig& r = rig_;
    const Vec3 m = mouth(f);
    const double gap = std::hypot(r.x - m.x, r.y - m.y);
    switch (r.st) {
      case St::Dangling: return game_.on && game_.st == Game::St::Waiting && game_.biteAt - game_.sinceCast < 0.28 ? smooth(260, 40, gap) : 0;
      case St::Strike: return r.bait ? smooth(340, 60, gap) : r.age < 0.16 ? 1.0 : 0.34 + 0.22 * std::pow(std::sin(r.age * 6.1), 2.0);
      case St::Fighting: return 0.22 + 0.20 * std::pow(std::sin(r.age * 2.3), 2.0);
      case St::Landed: return r.bait ? 0 : 0.26 + 0.16 * std::sin(r.age * 2.2);
      default: return 0;
    }
  }
  void stepJaws() {
    for (size_t i = 0; i < fish_.size(); ++i) {
      Fish& f = fish_[i];
      if (f.puffCooldown > 0) f.puffCooldown = std::max(0.0, f.puffCooldown - kStep);
      if (f.jawAge >= 0) {  // snaps at its prey
        f.jawAge += kStep;
        if (f.jawAge >= Chase::kSnap) f.jawAge = -1;
        f.jaw = f.jawAge < 0 ? 0 : 0.95 * std::sin(kPi * f.jawAge / Chase::kSnap);
        continue;
      }
      const bool lured = static_cast<int>(i) == rig_.taker && rig_.active();
      if (!lured && f.jaw <= 0) continue;
      f.jaw += ((lured ? gape(f) : 0) - f.jaw) * ease(kStep, 0.05);
      if (f.jaw < 0.004) f.jaw = 0;
    }
  }

  // --- fish that sit -----------------------------------------------------------------------------
  // Where a fish rests at x: belly on the ground, but never below the edge of the picture.
  double perchAt(const Fish& f, double x) const {
    return std::min(lowest(f, x), onScreenBottom(x) - 16 - 0.5 * spec(f).height * drawn(f));
  }
  void settleDown(Fish& f, const Species& sp) {
    f.pos.z = f.zHome = uni(std::max(sp.zLo, 0.82), std::min(sp.zHi, 0.95));
    const auto s = static_cast<size_t>(screenAt(clampd(f.pos.x, 0, kWorldW)));
    f.pos.x = clampd(f.pos.x, screenX_[s] + 80, screenX_[s] + kScreens[s].w - 80);
    f.pos.y = perchAt(f, f.pos.x);
    f.yaw = std::cos(f.yaw) >= 0 ? 0.28 : kPi - 0.28;
    f.vel = {};
    f.speed = 0;
    f.restLeft = uni(0.5, 9.0);
  }

  // Sculpin, goby and rockfish sit on a stone, quite still but for the breast fins, then hop over to the next one.
  void perch(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const double zLo = std::max(sp.zLo, 0.82), zHi = std::min(sp.zHi, 0.95);
    f.satiety = std::max(0.0, f.satiety - kStep * 0.11);
    f.chew = std::max(0.0, f.chew - kStep);
    f.hold = f.urge = 0;
    f.agility = 1;
    f.turnLatch = 0;
    const Vec3 old = f.pos;
    const auto face = [&](double dir, double rate) {
      f.yawRate = clampd(wrapPi((dir > 0 ? 0.28 : kPi - 0.28) - f.yaw) * 10, -rate, rate);
      f.yaw = wrapPi(f.yaw + f.yawRate * kStep);
    };
    const auto swam = [&](double pitchMax, double hz) {
      f.vel = {(f.pos.x - old.x) / kStep, (f.pos.y - old.y) / kStep, 0};
      f.speed = std::hypot(f.vel.x, f.vel.y);
      const double want = clampd(std::atan2(-f.vel.y, std::abs(f.vel.x) + 60), -pitchMax, pitchMax);
      f.pitch += (want - f.pitch) * ease(kStep, 0.06);
      f.phase = std::fmod(f.phase + kTau * hz * kStep, kTau);
      f.bend += (0.42 * std::sin(f.phase) - f.bend) * ease(kStep, 0.04);
    };

    if (f.transit && !game_.on) f.transit = false;
    if (f.transit) {  // called over to the player's monitor: low over the ground, without a stop
      const auto s = static_cast<size_t>(game_.screen);
      const double to = screenX_[s] + kScreens[s].w * (0.24 + 0.46 * std::fmod(f.id * 0.61803398875, 1.0)), dx = to - f.pos.x;
      f.hopAge = -1;
      f.pos.x += clampd(dx * 2, -330, 330) * kStep;
      f.pos.y += clampd((perchAt(f, f.pos.x) - 60 - f.pos.y) * 4, -420, 420) * kStep;
      f.pos.y = std::min(f.pos.y, perchAt(f, f.pos.x));
      face(dx, 7);
      swam(0.5, 3.6);
      if (std::abs(dx) < 40) f.transit = false;
      return;
    }

    if (f.hopAge >= 0) {
      f.hopAge += kStep;
      const double u = clampd(f.hopAge / f.hopDur, 0, 1), s = smooth(0, 1, u);
      f.pos.x = lerp(f.hopX0, f.hopX1, s);
      f.pos.y = std::min(lerp(f.hopY0, f.hopY1, s) - f.hopArc * 4 * u * (1 - u), perchAt(f, f.pos.x));
      face(f.hopX1 - f.hopX0, 7.5);
      swam(0.6, 4.6);
      snatch(f);
      if (u < 1) return;
      f.hopAge = -1;
      f.restLeft = uni(4.5, 9.5);
    }

    const double floor = perchAt(f, f.pos.x);
    if (floor - f.pos.y > 2.0 || f.pos.z < zLo - 1e-6 || f.pos.z > zHi + 1e-6) {  // let go by the angler: sinks back to the stones
      f.pos.z += clampd(clampd(f.pos.z, zLo, zHi) - f.pos.z, -0.25 * kStep, 0.25 * kStep);
      f.pos.y = std::min(perchAt(f, f.pos.x), f.pos.y + clampd((floor - f.pos.y) * 3, 24, 190) * kStep);
      swam(0.35, 1.6);
      return;
    }

    f.pos.y = floor;
    f.vel = {};
    f.speed = f.yawRate = f.bend = 0;
    f.pitch *= std::exp(-kStep / 0.08);
    f.effort = 0.1;
    f.phase = std::fmod(f.phase + 0.35 * kStep, kTau);
    f.restLeft -= kStep;
    double lead = 0;  // toward something edible within one hop
    if (f.satiety < 3 && f.chew <= 0) {
      double near = 170;
      for (const auto& p : pellets_) {
        const double d = std::hypot(p.x - f.pos.x, p.y - f.pos.y);
        if (d < near && p.y > f.pos.y - 60) { near = d; lead = p.x - f.pos.x; }
      }
      if (lead != 0 && f.restLeft > 0.4) f.restLeft = 0.4;
    }
    if (f.restLeft > 0) return;

    // The next stone: mostly toward where the others are, never up or down a cliff, never off this monitor.
    const Group& g = groups_[static_cast<size_t>(f.group)];
    const int s = screenAt(f.pos.x);
    const double x0 = screenX_[static_cast<size_t>(s)], x1 = x0 + kScreens[static_cast<size_t>(s)].w, home = g.goal.x - f.pos.x;
    double dir = lead != 0 ? lead : screenAt(g.goal.x) == s && std::abs(home) > 100 && uni(0, 1) < 0.7 ? home : uni(-1, 1);
    dir = dir >= 0 ? 1 : -1;
    for (int k = 0; k < 8; ++k, dir = -dir) {
      const double x = f.pos.x + dir * (lead != 0 && k == 0 ? clampd(std::abs(lead), 65, 155) : uni(65, 155));
      if (x < x0 + 70 || x > x1 - 70 || std::abs(perchAt(f, x) - f.pos.y) > 40 + 14 * k) continue;
      f.hopAge = 0;
      f.hopDur = uni(0.45, 0.75);
      f.hopX0 = f.pos.x;
      f.hopX1 = x;
      f.hopY0 = f.pos.y;
      f.hopY1 = perchAt(f, x);
      f.hopArc = uni(18, 38);
      return;
    }
    f.restLeft = uni(1.5, 3.0);
  }
  void snatch(Fish& f) {
    if (f.chew > 0 || pellets_.empty()) return;
    const Vec3 m = mouth(f);
    const auto it = std::find_if(pellets_.begin(), pellets_.end(), [&](const Pellet& p) { return std::hypot(p.x - m.x, p.y - m.y) < 14 + f.size * 0.2; });
    if (it == pellets_.end()) return;
    pellets_.erase(it);
    f.chew = uni(0.5, 1.1);
    f.satiety += 1;
  }

  // --- fish ------------------------------------------------------------------------------------
  void stepFish() {
    const size_t n = fish_.size();
    steer_.assign(n, Vec3{});
    hunting_.assign(n, 0.0);
    if (baitBall_.active) stepBaitBall();
    flock();
    if (raising()) keepFish();
    else stepWildPuff();
    const size_t taker = rig_.active() && rig_.taker >= 0 ? static_cast<size_t>(rig_.taker) : n;
    const bool noticed = rig_.st != Rig::St::Dropping || rig_.age > (rig_.lure == Lure::DryFly ? 0.6 : 1.1);
    const size_t played = game_.on && game_.st != Game::St::Casting ? taker : n;  // moved by the game, not by its instincts
    for (size_t i = 0; i < n; ++i) {
      if (i == played || fish_[i].away > 0) continue;
      const auto& sp = spec(fish_[i]);
      if (sp.habit == Habit::Leviathan || sp.habit == Habit::Drifter || sp.habit == Habit::Crawler ||
          sp.habit == Habit::Medusa || sp.mode == kFlatfish || is(fish_[i], kPercher)) continue;
      if (i == taker && noticed && !game_.on) {
        if (rig_.hooked() || rig_.fly()) continue;
        if (sp.habit == Habit::Lair || (rig_.lure == Lure::Aoriika && sp.habit == Habit::Bottom)) stalk(i);
        else shadowBait(i);
      }
      else guide(i);
    }
    for (size_t i = 0; i < n; ++i) {
      if (fish_[i].away > 0) continue;
      const auto& sp = spec(fish_[i]);
      if (i == played) playGame(i);
      else if (i == taker && noticed && !game_.on && rig_.fly() && rig_.st != Rig::St::Fighting) playFly(i);
      else if (i == taker && rig_.hooked() && !game_.on) fight(i);
      else if (primeval() && ambush_.active() && fish_[i].sp == kMosasaurus) pounce(fish_[i]);
      else if (sp.habit == Habit::Leviathan) sweep(fish_[i]);
      else if (sp.habit == Habit::Drifter) hover(i);
      else if (sp.habit == Habit::Crawler) crawl(i);
      else if (sp.habit == Habit::Medusa) pulseMedusa(i);
      else if (sp.mode == kFlatfish) swimFlatfish(i);
      else if (is(fish_[i], kPercher)) perch(i);
      else swim(i);
    }
  }

  struct Acc { Vec3 sep, ali, coh; double wAli = 0, wCoh = 0; };

  // Separation for everyone, alignment + cohesion inside each schooling group.
  void flock() {
    const size_t n = fish_.size();
    auto& acc = flockAcc_;
    acc.assign(n, Acc{});
    flockDraw_.resize(n);
    flockHead_.resize(n);
    for (size_t i = 0; i < n; ++i) {
      flockDraw_[i] = drawn(fish_[i]);
      flockHead_[i] = heading(fish_[i]);
    }
    const double sight = primeval() ? 900.0 : 520.0;  // giants have to see each other from farther away
    const double sightSq = sight * sight;
    constexpr double kBaitSight = 116.0;              // compact neighbour cutoff for sardine-vs-sardine
    constexpr double kBaitSightSq = kBaitSight * kBaitSight;
    for (size_t i = 0; i < n; ++i) {
      const Fish& a = fish_[i];
      if (a.away > 0) continue;
      const auto& spA = spec(a);
      if (spA.habit == Habit::Leviathan || spA.habit == Habit::Crawler) continue;
      const bool aBait = spA.habit == Habit::BaitBall;
      const double drawA = flockDraw_[i];
      for (size_t j = i + 1; j < n; ++j) {
        const Fish& b = fish_[j];
        if (b.away > 0) continue;
        const auto& spB = spec(b);
        if (spB.habit == Habit::Leviathan || spB.habit == Habit::Crawler) continue;
        const bool bothBait = aBait && spB.habit == Habit::BaitBall;
        const double maxR = bothBait ? kBaitSight : sight;
        const double dx = b.pos.x - a.pos.x;
        if (std::abs(dx) > maxR) continue;
        const double dy = b.pos.y - a.pos.y;
        if (std::abs(dy) > maxR) continue;
        // Depth counts for less than its true distance: overlap on screen is what reads as a collision.
        const double dz = (b.pos.z - a.pos.z) * (kDepthUnits * 0.55);
        const double distSq = dx * dx + dy * dy + dz * dz;
        if (distSq > (bothBait ? kBaitSightSq : sightSq)) continue;
        const double dist = std::max(1.0, std::sqrt(distSq));
        const bool mates = a.group == b.group;
        const double room = (drawA + flockDraw_[j]) * (bothBait ? 0.46 : mates ? 0.52 : 0.68);
        if (dist < room) {
          const double push = (room - dist) / room;
          const Vec3 dir{dx / dist * 0.8, dy / dist * 1.25, dz / dist};
          const double ab = b.size / (a.size + b.size);  // the smaller fish yields more
          acc[i].sep += dir * (-push * 2.0 * ab);
          acc[j].sep += dir * (push * 2.0 * (1 - ab));
        }
        if (!mates || spA.percept <= 0) continue;
        const double range = bothBait ? std::min(kBaitSight, spA.percept * 0.5 * (a.size + b.size))
                                      : spA.percept * 0.5 * (a.size + b.size);
        if (dist > range) continue;
        const Vec3 d{dx, dy, dz};
        const double w = 1.0 - dist / range;
        acc[i].ali += flockHead_[j] * w; acc[i].wAli += w;
        acc[j].ali += flockHead_[i] * w; acc[j].wAli += w;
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

  // --- bait ball, benthic crawlers, medusae & flatfish -----------------------------------------
  void initBaitSardine(Fish& f, const Species& sp, int idx, int total) {
    // Golden-spiral distribution across the 3D oblate vortex shell, already aligned with the swirl.
    const double u = (static_cast<double>(idx) + 0.5) / std::max(1, total);
    const double phi = std::acos(clampd(1.0 - 2.0 * u, -1.0, 1.0));
    const double theta = kTau * idx * 0.61803398875;
    const double r = baitBall_.radius * lerp(0.46, 0.98, std::cbrt(uni(0.15, 1.0)));
    const double rx = r * std::sin(phi) * std::cos(theta);
    const double ry = (r / 1.45) * std::cos(phi);
    const double rz = r * std::sin(phi) * std::sin(theta);
    const auto [lo, hi] = band(clampd(baitBall_.center.x + rx, 60, kWorldW - 60));
    f.pos.x = clampd(baitBall_.center.x + rx, 80, kWorldW - 80);
    f.pos.y = clampd(baitBall_.center.y + ry, lo + 40, hi - 80);
    f.pos.z = clampd(baitBall_.center.z + rz / kDepthUnits, sp.zLo, sp.zHi);
    f.zHome = f.pos.z;
    // Azimuthal tangent in (x, z): cross((0, 1, 0), (rx, 0, rz)) * swirlSign = (rz, 0, -rx) * swirlSign
    const double tx = rz * baitBall_.swirlSign, tz = -rx * baitBall_.swirlSign;
    f.yaw = std::atan2(tz, tx);
    f.offset = {};
  }

  void pickBaitGoal() {
    const int here = screenAt(baitBall_.center.x);
    int s = uni(0, 1) < 0.68 ? order_[static_cast<size_t>(uni(0, 2.999))] : quietScreen();
    const auto idx = static_cast<size_t>(std::find(order_.begin(), order_.end(), here) - order_.begin());
    if (s == here && uni(0, 1) < 0.72) s = order_[(idx + 1u + (uni(0, 1) < 0.5 ? 0u : 1u)) % 3u];
    const auto su = static_cast<size_t>(s);
    const auto& def = kScreens[su];
    double gx = clampd(screenX_[su] + uni(0.22, 0.78) * def.w, 450.0, kWorldW - 450.0);
    double gz = uni(0.60, 0.84);
    // Keep clear of tall cliff walls on portrait / edge screens so the bait ball stays out in full view.
    for (const auto& r : habitat_->reefs) {
      if (r.screen != s || r.ry < 380) continue;
      const double rcx = screenX_[su] + r.cx;
      if (std::abs(gx - rcx) < r.rx + 180) {
        gx = r.cx > def.w * 0.5 ? clampd(rcx - r.rx - 180, std::max(450.0, screenX_[su] + 180), screenX_[su] + def.w - 180)
                                : clampd(rcx + r.rx + 180, screenX_[su] + 180, std::min(kWorldW - 450.0, screenX_[su] + def.w - 180));
        gz = std::max(gz, 0.80);
      }
    }
    const auto [lo, hi] = band(gx);
    const double gy = clampd(lerp(lo, hi, uni(0.22, 0.44)), lo + 205, std::min(hi - 250, groundAt(gx, gz) - 245));
    baitBall_.goal = {gx, gy, gz};
    baitBall_.goalTimer = uni(14.0, 23.0);
    if (uni(0, 1) < 0.25) baitBall_.swirlSign = -baitBall_.swirlSign;
  }

  void stepBaitBall() {
    BaitBall& b = baitBall_;
    b.goalTimer -= kStep;
    const double toGoalDist = std::hypot(b.goal.x - b.center.x, b.goal.y - b.center.y);
    if (b.goalTimer <= 0 || toGoalDist < 140.0) pickBaitGoal();

    const Vec3 diff{b.goal.x - b.center.x, b.goal.y - b.center.y, (b.goal.z - b.center.z) * kDepthUnits};
    const double dLen = diff.len();
    const double driftSpeed = lerp(24.0, 44.0, smooth(80.0, 520.0, dLen)) * (1.0 + 0.25 * b.threat);
    const Vec3 water = current_.at(b.center.x, b.center.y, t_) * 0.22;
    const Vec3 wantVel = (dLen > 1.0 ? diff * (driftSpeed / dLen) : Vec3{}) + Vec3{water.x, water.y * 0.6, 0};
    b.vel += (wantVel - b.vel) * ease(kStep, 1.8);
    b.center.x = clampd(b.center.x + b.vel.x * kStep, 450.0, kWorldW - 450.0);
    const auto [lo, hi] = band(b.center.x);
    const double yLo = lo + 195.0, yHi = std::min(hi - 240.0, groundAt(b.center.x, b.center.z) - 235.0);
    b.center.y = clampd(b.center.y + b.vel.y * kStep, yLo, std::max(yLo + 20.0, yHi));
    b.center.z = clampd(b.center.z + (b.vel.z / kDepthUnits) * kStep, 0.60, 0.84);

    // Measure closest predator (suzuki / hiramasa) to the ball center.
    double minPredDist = 1e9;
    for (size_t i = 0; i < fish_.size(); ++i) {
      const Fish& p = fish_[i];
      if (p.away > 0 || !(((predatorBits_ >> static_cast<unsigned>(p.sp)) & 1u) || static_cast<int>(i) == b.raider)) continue;
      const Vec3 pm = mouth(p);
      const double d = Vec3{pm.x - b.center.x, pm.y - b.center.y, (pm.z - b.center.z) * (kDepthUnits * 0.45)}.len();
      minPredDist = std::min(minPredDist, d);
    }
    const double threatWant = minPredDist < 540.0 ? smooth(540.0, 145.0, minPredDist) : 0.0;
    b.threat += (threatWant - b.threat) * ease(kStep, threatWant > b.threat ? 0.12 : 0.70);
    const double rWant = lerp(250.0, 140.0, b.threat);
    b.radius += (rWant - b.radius) * ease(kStep, b.threat > 0.25 ? 0.18 : 0.85);

    // Periodic predator cleave: every 9-16s, one suzuki or hiramasa charges straight through baitBall_.center for 2.8s.
    if (b.raidLeft > 0) {
      b.raidLeft -= kStep;
      const bool valid = b.raider >= 0 && static_cast<size_t>(b.raider) < fish_.size() &&
                         fish_[static_cast<size_t>(b.raider)].away <= 0 && b.raider != rig_.taker;
      if (!valid || b.raidLeft <= 0) {
        if (valid) {
          Fish& pred = fish_[static_cast<size_t>(b.raider)];
          pred.urge = 0;
          pred.agility = 1.0;
        }
        b.raider = -1;
        b.raidLeft = 0;
      } else {
        const Fish& pred = fish_[static_cast<size_t>(b.raider)];
        const double dCenter = std::hypot(b.center.x - pred.pos.x, b.center.y - pred.pos.y);
        if (dCenter < 110.0 && !b.passedCenter) {
          b.passedCenter = true;
          if (!settling_) moment(Moment::Kind::BaitRaid, b.center.x, b.center.y, true);
        }
      }
    } else if (!settling_) {
      b.raidTimer -= kStep;
      if (b.raidTimer <= 0) {
        b.raidTimer = uni(9.0, 16.0) * lerp(1.2, 0.8, zest());
        int best = -1;
        double bestScore = 1e18;
        for (size_t i = 0; i < fish_.size(); ++i) {
          const Fish& p = fish_[i];
          if (p.away > 0 || static_cast<int>(i) == rig_.taker) continue;
          if (!is(p, kRaider) || static_cast<int>(i) == chase_.pred) continue;
          const double d = std::hypot(p.pos.x - b.center.x, p.pos.y - b.center.y);
          // Prefer a predator with enough run-up (200..1500 u) and slightly favour suzuki / seal when present.
          const std::string_view pKey = spec(p).key;
          const bool agileRaider = pKey == "suzuki" || pKey == "seal";
          const double score = (std::abs(d - 520.0) + (agileRaider ? 0.0 : 180.0)) * uni(0.7, 1.3);
          if (score < bestScore) { bestScore = score; best = static_cast<int>(i); }
        }
        if (best >= 0) {
          b.raider = best;
          b.raidLeft = 2.8;
          b.passedCenter = false;
          const Fish& pred = fish_[static_cast<size_t>(best)];
          const Vec3 dir{b.center.x - pred.pos.x, b.center.y - pred.pos.y, (b.center.z - pred.pos.z) * kDepthUnits};
          b.raidDir = dir.len() > 1.0 ? dir.unit() : Vec3{std::cos(pred.yaw) >= 0 ? 1.0 : -1.0, 0, 0};
        }
      }
    }
  }

  void guideBaitBall(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const BaitBall& b = baitBall_;
    const double R = b.radius;
    constexpr double kAspectY = 1.45;  // gentle vertical flattening into a sleek living torus/sphere

    const Vec3 rel{f.pos.x - b.center.x, (f.pos.y - b.center.y) * kAspectY, (f.pos.z - b.center.z) * kDepthUnits};
    const double r = std::max(1.0, rel.len());
    const Vec3 rHat = rel * (1.0 / r);

    // Precessing vortex axis + azimuthal cross-product swirl + poloidal minor-tube roll.
    const Vec3 axis = Vec3{0.11 * std::sin(t_ * 0.33), 1.0, 0.09 * std::cos(t_ * 0.27)}.unit();
    Vec3 tang{axis.y * rel.z - axis.z * rel.y, axis.z * rel.x - axis.x * rel.z, axis.x * rel.y - axis.y * rel.x};
    tang = tang * b.swirlSign;
    const double tangLen = tang.len();
    const Vec3 tHat = tangLen > 1e-6 ? tang * (1.0 / tangLen) : Vec3{b.swirlSign, 0, 0};

    const double rho = std::max(1.0, std::hypot(rel.x, rel.z));
    const Vec3 rhoHat{rel.x / rho, 0.0, rel.z / rho};
    const double tubeDr = (rho - 0.72 * R) / R;
    const double tubeDy = rel.y / R;
    const Vec3 poloidal = rhoHat * (-0.26 * tubeDy) + Vec3{0, 0.26 * tubeDr, 0};

    const double shell = R * (0.46 + 0.54 * std::fmod(f.id * 0.61803398875, 1.0));
    const double radialErr = (r - shell) / R;
    const double inward = 0.38 * lerp(1.0, 1.65, b.threat) + 2.25 * radialErr;
    Vec3 vortex = tHat * (1.32 * lerp(1.0, 1.45, b.threat)) + poloidal - rHat * inward;
    vortex.y /= kAspectY;

    Vec3 D = steer_[i] * 0.62 + vortex * 2.25;
    f.wanderYaw += (-f.wanderYaw * 0.65) * kStep + gauss() * 0.36 * std::sqrt(kStep);
    D.x += -std::sin(f.yaw) * f.wanderYaw * 0.16;
    D.z += std::cos(f.yaw) * f.wanderYaw * 0.16;

    // Predator proximity: vacuole / fountain split within 210 units of predator mouth + panic silver-glint flash.
    double localSplit = 0.0;
    double minMouthDist = 1e9;
    for (size_t k = 0; k < fish_.size(); ++k) {
      const Fish& p = fish_[k];
      if (p.away > 0) continue;
      const bool pred = ((predatorBits_ >> static_cast<unsigned>(p.sp)) & 1u) != 0 || static_cast<int>(k) == b.raider || static_cast<int>(k) == chase_.pred;
      const bool lungingFlat = spec(p).mode == kFlatfish && p.dart > 0.35;
      if (!pred && !lungingFlat) continue;
      const Vec3 pm = mouth(p), ph = heading(p);
      const Vec3 awayM{f.pos.x - pm.x, f.pos.y - pm.y, (f.pos.z - pm.z) * (kDepthUnits * 0.55)};
      const Vec3 awayC{f.pos.x - p.pos.x, f.pos.y - p.pos.y, (f.pos.z - p.pos.z) * (kDepthUnits * 0.55)};
      const double dM = std::max(1.0, awayM.len());
      const double dC = std::max(1.0, awayC.len()) * 1.08;
      const double dEff = std::min(dM, dC);
      minMouthDist = std::min(minMouthDist, dEff);
      if (dEff < 210.0) {
        const double split = smooth(210.0, 38.0, dEff);
        const Vec3 base = (dM <= dC ? awayM * (1.0 / dM) : awayC * (1.0 / std::max(1.0, awayC.len())));
        const double ahead = base.x * ph.x + base.y * ph.y + base.z * ph.z;
        Vec3 fountain = base - ph * (0.78 * std::max(0.0, ahead));
        if (fountain.len() < 0.25)
          fountain = Vec3{-ph.y, ph.x * ((f.id & 1) ? 1.0 : -1.0), (f.id & 2) ? 0.65 : -0.65};
        fountain = fountain.unit();
        D = D * (1.0 - 0.58 * split) + Vec3{fountain.x, fountain.y * 0.90, fountain.z * 0.95} * (5.8 * split);
        localSplit = std::max(localSplit, split);
      }
    }

    if (const double burst = scatterFrom(f, D); burst > 0) localSplit = std::max(localSplit, burst);

    const double nearThreat = minMouthDist < 540.0 ? smooth(540.0, 150.0, minMouthDist) : 0.0;
    const double panic = clampd(std::max({localSplit, nearThreat * 0.88, b.threat * 0.72}), 0.0, 1.0);
    const double glint = panic > 0.015 ? panic * (0.84 + 0.16 * std::sin(t_ * 17.0 + f.id * 1.73)) : 0.0;
    f.puff += (glint - f.puff) * ease(kStep, glint > f.puff ? 0.05 : 0.30);
    f.puff = f.puff < 0.001 ? 0.0 : clampd(f.puff, 0.0, 1.0);

    // 1.8x swirl boost when threatened; stragglers outside the shell sprint back into formation.
    const double alert = std::max(b.threat, localSplit);
    if (alert > 0.02) {
      f.urge = f.cruise * lerp(1.0, 1.8, alert) * (localSplit > 0.2 ? lerp(1.0, 1.12, localSplit) : 1.0);
      f.agility = lerp(1.0, 2.05, alert);
    } else if (r > R * 1.38) {
      f.urge = f.cruise * lerp(1.05, 1.48, clampd((r - R * 1.38) / 240.0, 0.0, 1.0));
      f.agility = 1.40;
    } else {
      f.urge = 0;
      f.agility = 1.0;
    }
    f.goalDist = r;

    // Soft boundaries & depth limits.
    const double ax = f.pos.x + f.vel.x * 0.55, ay = f.pos.y + f.vel.y * 0.55;
    if (ax < 90) D.x += 2.8 * std::min(1.5, (90 - ax) / 90.0);
    if (ax > kWorldW - 90) D.x -= 2.8 * std::min(1.5, (ax - (kWorldW - 90)) / 90.0);
    const auto [lo, hi] = band(clampd(ax, 0, kWorldW));
    const double half = f.size * sp.height * 0.5;
    const double yTop = lo + half + 18, yBot = std::min(hi - half - 18, lowest(f, clampd(ax, 0, kWorldW)));
    if (ay < yTop) D.y += 2.6 * std::min(1.6, (yTop - ay) / 80.0);
    if (ay > yBot) D.y -= 2.6 * std::min(1.6, (ay - yBot) / 80.0);
    if (f.pos.z < sp.zLo + 0.03) D.z += (sp.zLo + 0.03 - f.pos.z) * 8.0;
    if (f.pos.z > sp.zHi - 0.03) D.z -= (f.pos.z - (sp.zHi - 0.03)) * 8.0;

    if (!pellets_.empty() && b.threat < 0.25) {
      // Nibble pellets that drift right into the bait ball without breaking the sphere apart.
      const Vec3 m = mouth(f);
      for (size_t k = 0; k < pellets_.size(); ++k) {
        if (std::hypot(pellets_[k].x - m.x, pellets_[k].y - m.y) < 10 + f.size * 0.14) {
          pellets_.erase(pellets_.begin() + static_cast<std::ptrdiff_t>(k));
          break;
        }
      }
    }
    if (mermaid_.present && !settling_) escort(f, sp, D);
    steer_[i] = D;
  }

  // Picks a foreground boulder / coral head (ry < 390) on screen s so crawlers sit directly on visible rock/floor.
  int pickCrawlerRock(int s, int ordinal) const {
    const bool tall = kScreens[static_cast<size_t>(s)].portrait;
    std::array<int, 9> fg{}, any{};
    size_t nFg = 0, nAny = 0;
    for (size_t k = 0; k < habitat_->reefs.size(); ++k) {
      const Reef& r = habitat_->reefs[k];
      if (r.screen != s) continue;
      any[nAny++] = static_cast<int>(k);
      if (r.ry < 390 && r.cy >= (tall ? 1400 : 1240)) fg[nFg++] = static_cast<int>(k);
    }
    if (nFg > 0) return fg[static_cast<size_t>(ordinal) % nFg];
    if (nAny > 0) return any[static_cast<size_t>(ordinal) % nAny];
    return -1;
  }

  double crawlerLedgeY(const Fish& f, const Species& sp, double worldX, double localX) const {
    const double floorY = sandFloor(f, worldX);
    if (f.anchorIdx < 0 || static_cast<size_t>(f.anchorIdx) >= habitat_->reefs.size()) return floorY;
    const Reef& r = habitat_->reefs[static_cast<size_t>(f.anchorIdx)];
    const double u = clampd((localX - r.cx) / std::max(40.0, r.rx), -0.82, 0.82);
    const double dome = std::sqrt(std::max(0.0, 1.0 - u * u));
    const std::string_view key = sp.key;
    // iseebi patrols low cave/crevice bases; crab/starfish/cleaner_shrimp cling to the boulder shelf.
    const double shelf = key == "iseebi" ? -0.16 : key == "crab" ? 0.24 : key == "starfish" ? 0.28 : 0.36;
    const double rockY = r.ry >= 390 ? floorY - 18.0 : r.cy - r.ry * shelf * dome;
    const auto [lo, hi] = band(worldX);
    return clampd(std::min(rockY, floorY), lerp(lo, hi, 0.72), floorY);
  }

  void initCrawler(Fish& f, const Species& sp, int ordinal) {
    // Spread benthic life across all three monitors; iseebi favours picard + one landscape cave rock.
    const std::string_view key = sp.key;
    const int s = key == "iseebi" ? (ordinal % 2 == 0 ? 2 : 0) : (ordinal % 3);
    f.anchorScreen = s;
    f.anchorIdx = pickCrawlerRock(s, ordinal);
    f.anchorU = clampd(uni(-0.56, 0.56), -0.65, 0.65);
    f.crawlDir = (ordinal & 1) ? 1.0 : -1.0;
    f.gaitMoving = key == "iseebi";
    f.gaitTimer = key == "crab" ? uni(1.5, 5.0) : uni(1.2, 3.2);
    f.pos.z = uni(std::max(sp.zLo, 0.85), sp.zHi);  // >= kReefFront so never masked behind rock depth maps
    f.zHome = f.pos.z;
    const auto su = static_cast<size_t>(s);
    const double w = kScreens[su].w;
    double localX = w * 0.5;
    if (f.anchorIdx >= 0) {
      const Reef& r = habitat_->reefs[static_cast<size_t>(f.anchorIdx)];
      localX = clampd(r.cx + f.anchorU * std::min(r.rx * 0.78, 210.0), 75.0, w - 75.0);
    }
    f.pos.x = screenX_[su] + localX;
    f.pos.y = crawlerLedgeY(f, sp, f.pos.x, localX);
    f.vel = {};
    f.pitch = f.bend = 0;
    f.yaw = key == "crab" ? (f.crawlDir > 0 ? 0.68 : kPi - 0.68) : (f.crawlDir > 0 ? 0.25 : kPi - 0.25);
  }

  void crawl(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const std::string_view key = sp.key;
    const auto su = static_cast<size_t>(std::clamp(f.anchorScreen, 0, 2));
    const double x0 = screenX_[su], w = kScreens[su].w;
    const bool hasRock = f.anchorIdx >= 0 && static_cast<size_t>(f.anchorIdx) < habitat_->reefs.size();
    const double centerLocal = hasRock ? clampd(habitat_->reefs[static_cast<size_t>(f.anchorIdx)].cx, 110.0, w - 110.0) : w * 0.5;
    const double span = hasRock ? std::min(habitat_->reefs[static_cast<size_t>(f.anchorIdx)].rx * 0.74, 185.0) : 140.0;
    const double minLocal = std::max(70.0, centerLocal - span);
    const double maxLocal = std::min(w - 70.0, centerLocal + span);
    double localX = clampd(f.pos.x - x0, minLocal, maxLocal);

    double vxWant = 0.0;
    double beatHz = 0.18;
    double wantYaw = f.yaw;

    if (key == "starfish") {
      // Practically stationary: ~0.5 u/s imperceptible creep, 0.18 Hz tube-foot breathing, pitch = 0.
      if (localX <= minLocal + 4) f.crawlDir = 1.0;
      else if (localX >= maxLocal - 4) f.crawlDir = -1.0;
      vxWant = f.crawlDir * 0.5;
      beatHz = 0.18;
      wantYaw = 0.55 + 0.22 * std::sin(t_ * 0.04 + f.id * 1.7);
    } else if (key == "crab") {
      // Alternating 3.2-6.5s pauses and 1.1s sideways rock-creeping bursts at 18-26 u/s, facing obliquely toward viewer.
      f.gaitTimer -= kStep;
      if (f.gaitTimer <= 0) {
        f.gaitMoving = !f.gaitMoving;
        if (f.gaitMoving) {
          f.gaitTimer = 1.1;
          f.cruise = uni(18.0, 26.0);
          if (localX <= minLocal + 22) f.crawlDir = 1.0;
          else if (localX >= maxLocal - 22) f.crawlDir = -1.0;
          else if (uni(0, 1) < 0.35) f.crawlDir = -f.crawlDir;
        } else {
          f.gaitTimer = uni(3.2, 6.5);
        }
      }
      if ((f.crawlDir < 0 && localX <= minLocal + 4) || (f.crawlDir > 0 && localX >= maxLocal - 4)) f.crawlDir = -f.crawlDir;
      vxWant = f.gaitMoving ? f.crawlDir * f.cruise : 0.0;
      beatHz = f.gaitMoving ? 2.35 : 0.24;
      // Oblique viewer-facing stance (yaw in ~[0.45, 0.95] or [pi - 0.95, pi - 0.45], sideways to creep).
      const double oblique = 0.72 + 0.16 * std::sin(t_ * 0.23 + f.id);
      wantYaw = (f.id & 1) ? oblique : (kPi - oblique);
    } else if (key == "iseebi") {
      // Sits in its crevice for a while, then walks on along the base, antennae sweeping ahead.
      f.gaitTimer -= kStep;
      if (f.gaitTimer <= 0) {
        f.gaitMoving = !f.gaitMoving;
        f.gaitTimer = f.gaitMoving ? uni(1.6, 2.8) : uni(2.2, 4.8);
        if (f.gaitMoving) f.cruise = uni(10.0, 16.0);
      }
      if (localX <= minLocal + 8) f.crawlDir = 1.0;
      else if (localX >= maxLocal - 8) f.crawlDir = -1.0;
      vxWant = f.gaitMoving ? f.crawlDir * f.cruise : 0.0;
      beatHz = f.gaitMoving ? 0.85 : 0.30;
      wantYaw = f.crawlDir > 0 ? 0.30 : (kPi - 0.30);
    } else {
      // cleaner_shrimp: perched on coral/night-rock ledges, 4-10 u/s short hops + 1.15 Hz cleaning sway.
      f.gaitTimer -= kStep;
      if (f.gaitTimer <= 0) {
        f.gaitMoving = !f.gaitMoving;
        if (f.gaitMoving) {
          f.gaitTimer = uni(0.75, 1.25);
          f.cruise = uni(4.0, 10.0);
          if (localX <= minLocal + 14) f.crawlDir = 1.0;
          else if (localX >= maxLocal - 14) f.crawlDir = -1.0;
          else if (uni(0, 1) < 0.45) f.crawlDir = -f.crawlDir;
        } else {
          f.gaitTimer = uni(1.8, 3.8);
        }
      }
      if ((f.crawlDir < 0 && localX <= minLocal + 4) || (f.crawlDir > 0 && localX >= maxLocal - 4)) f.crawlDir = -f.crawlDir;
      const double sway = 2.4 * std::cos(f.phase);
      vxWant = (f.gaitMoving ? f.crawlDir * f.cruise : 0.0) + sway;
      beatHz = 1.15;
      wantYaw = f.crawlDir > 0 ? 0.36 : (kPi - 0.36);
    }

    f.phase = std::fmod(f.phase + kTau * beatHz * kStep, kTau);
    const double diff = wrapPi(wantYaw - f.yaw);
    f.yawRate += (clampd(diff * 1.8, -sp.turnMax, sp.turnMax) - f.yawRate) * ease(kStep, sp.turnTau);
    f.yaw = wrapPi(f.yaw + f.yawRate * kStep);
    f.pitch = 0.0;
    f.bend += (clampd(f.yawRate * 0.18, -0.25, 0.25) - f.bend) * ease(kStep, 0.25);

    f.vel.x += (vxWant - f.vel.x) * ease(kStep, key == "crab" ? 0.08 : 0.18);
    if (vxWant == 0.0 && std::abs(f.vel.x) < 0.4) f.vel.x = 0;  // a rest is a rest
    localX = clampd(localX + f.vel.x * kStep, minLocal, maxLocal);
    const double nextWorldX = x0 + localX;
    const double yWant = crawlerLedgeY(f, sp, nextWorldX, localX);
    const double vyWant = clampd((yWant - f.pos.y) * 6.0, -24.0, 24.0);
    f.vel.y += (vyWant - f.vel.y) * ease(kStep, 0.12);
    f.vel.z = 0;
    f.pos.x = nextWorldX;
    f.pos.y = clampd(f.pos.y + f.vel.y * kStep, yWant - 6.0, sandFloor(f, nextWorldX));
    const double zMin = std::max(sp.zLo, 0.85);
    const double zWant = clampd(f.zHome + 0.012 * std::sin(t_ * 0.11 + f.id), zMin, sp.zHi);
    f.pos.z = clampd(f.pos.z + (zWant - f.pos.z) * ease(kStep, 1.5), zMin, sp.zHi);
    f.speed = std::hypot(f.vel.x, f.vel.y);
  }

  void pulseMedusa(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const auto& g = groups_[static_cast<size_t>(f.group)];
    const double u0 = std::fmod(f.id * 0.61803398875, 1.0);
    const double u1 = std::fmod(f.id * 0.38196601125, 1.0);

    // Rhythmic pulsing bell jet at 0.38-0.52 Hz + slow continuous 360-deg yaw drift (0.08-0.16 rad/s).
    const double freq = lerp(0.38, 0.52, u0);
    f.phase = std::fmod(f.phase + kTau * freq * kStep, kTau);
    const double spin = ((f.id & 1) ? 1.0 : -1.0) * lerp(0.08, 0.16, u1);
    f.yawRate = spin;
    f.yaw = wrapPi(f.yaw + spin * kStep);
    const double wantPitch = clampd(0.08 * std::sin(t_ * 0.24 + f.id * 1.7), -0.10, 0.10);
    f.pitch += (wantPitch - f.pitch) * ease(kStep, 0.65);
    f.bend = clampd(0.10 * std::sin(f.phase - 0.5), -0.18, 0.18);

    const double s = std::sin(f.phase);
    const double pulse = s > 0.0 ? s * s : 0.0;
    const Vec3 water = current_.at(f.pos.x, f.pos.y, t_) * 0.32;
    const Vec3 room = steer_[i] * 14.0;
    const double toX = g.goal.x + f.offset.x - f.pos.x;
    const double toY = g.goal.y + f.offset.y - f.pos.y;

    // Upward + drift push on bell contraction (sin(phase) > 0), soft slow sink between pulses.
    const double vyJet = s > 0.0 ? -f.cruise * (1.55 * pulse) : f.cruise * 0.52;
    const double vxDrift = clampd(toX * 0.032, -8.5, 8.5) + (s > 0.0 ? std::cos(f.yaw) * f.cruise * 0.42 * pulse : 0.0);
    const Vec3 want{vxDrift + water.x + clampd(room.x, -22.0, 22.0),
                    vyJet + clampd(toY * 0.035, -5.5, 5.5) + water.y + clampd(room.y, -20.0, 20.0), 0.0};
    f.vel += (want - f.vel) * ease(kStep, 0.40);

    const auto [lo, hi] = band(f.pos.x);
    const double yTop = lo + 90.0;
    const double yBot = std::max(yTop + 40.0, std::min(hi - 110.0, lowest(f, f.pos.x) - 24.0));
    if (f.pos.y < yTop) f.vel.y += (yTop - f.pos.y) * 1.15 * kStep * 18.0;
    if (f.pos.y > yBot) f.vel.y -= (f.pos.y - yBot) * 1.15 * kStep * 18.0;
    if (f.pos.x < 140.0) f.vel.x += (140.0 - f.pos.x) * 0.35 * kStep * 12.0;
    if (f.pos.x > kWorldW - 140.0) f.vel.x -= (f.pos.x - (kWorldW - 140.0)) * 0.35 * kStep * 12.0;

    const double k = pace(f.pos.z);
    f.pos.x = clampd(f.pos.x + f.vel.x * k * kStep, 70.0, kWorldW - 70.0);
    const auto [lo2, hi2] = band(f.pos.x);
    const double hardTop = lo2 + 76.0, hardBot = std::max(hardTop + 30.0, std::min(hi2 - 96.0, lowest(f, f.pos.x)));
    f.pos.y = clampd(f.pos.y + f.vel.y * k * kStep, hardTop, hardBot);
    const double zWant = clampd(lerp(f.zHome, g.goal.z, 0.65) + 0.04 * std::sin(t_ * 0.055 + f.id), sp.zLo, sp.zHi);
    f.pos.z = clampd(f.pos.z + clampd((zWant - f.pos.z) * 0.18, -0.02, 0.02) * kStep, sp.zLo, sp.zHi);
    f.speed = std::hypot(f.vel.x, f.vel.y);
  }

  void initFlatfish(Fish& f, const Species& sp, int nth) {
    // Place one on scotty's sandy floor and one on picard/spock so sandy flats are inhabited from the start.
    const int s = nth == 0 ? 1 : (nth % 2 == 1 ? 2 : 0);
    f.anchorScreen = s;
    const auto su = static_cast<size_t>(s);
    f.pos.z = uni(std::max(sp.zLo, 0.82), std::min(sp.zHi, 0.94));
    f.zHome = f.pos.z;
    f.pos.x = screenX_[su] + uni(0.20, 0.80) * kScreens[su].w;
    f.pos.y = perchAt(f, f.pos.x);
    f.vel = {};
    f.speed = 0;
    f.pitch = f.bend = 0;
    f.crawlDir = uni(0, 1) < 0.5 ? -1.0 : 1.0;
    f.yaw = f.crawlDir > 0 ? 0.0 : kPi;
    f.gaitMoving = false;
    f.gaitTimer = uni(6.0, 14.0);
  }

  void swimFlatfish(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const bool isHirame = std::string_view(sp.key) == "hirame";
    f.chew = std::max(0.0, f.chew - kStep);

    // Hirame upward ambush lunge when a sardine or sinking pellet passes within 220 units overhead.
    if (isHirame && f.dart <= 0 && f.chew <= 0 && !f.transit) {
      double bestD = 220.0;
      Vec3 prey{};
      bool found = false;
      for (const auto& p : pellets_) {
        if (p.y > f.pos.y - 8.0) continue;
        const double d = std::hypot(p.x - f.pos.x, p.y - f.pos.y);
        if (d < bestD) { bestD = d; prey = {p.x, p.y, p.z}; found = true; }
      }
      if (!found && baitSp_ >= 0) {
        for (const auto& s : fish_) {
          if (s.sp != baitSp_ || s.away > 0 || s.pos.y > f.pos.y - 18.0) continue;
          const double d = std::hypot(s.pos.x - f.pos.x, s.pos.y - f.pos.y);
          if (d < bestD) { bestD = d; prey = s.pos; found = true; }
        }
      }
      if (found) {
        f.dart = 1.05;
        f.dartTo = {clampd(prey.x - f.pos.x, -145.0, 145.0), clampd(prey.y - f.pos.y, -175.0, -55.0), 0.0};
        f.crawlDir = f.dartTo.x >= 0 ? 1.0 : -1.0;
        f.chew = uni(6.0, 10.0);
      }
    }

    const double bed = perchAt(f, f.pos.x);

    // Executing upward ambush lunge (first half surging up, second half planing back onto sand).
    if (f.dart > 0) {
      f.dart -= kStep;
      const bool rising = f.dart > 0.55;
      const double wantYaw = f.crawlDir > 0 ? 0.0 : kPi;
      const double diff = wrapPi(wantYaw - f.yaw);
      f.yawRate += (clampd(diff * 3.0, -sp.turnMax * 2.0, sp.turnMax * 2.0) - f.yawRate) * ease(kStep, 0.14);
      f.yaw = wrapPi(f.yaw + f.yawRate * kStep);

      Vec3 wantVel;
      double wantPitch = 0.0;
      if (rising) {
        wantVel = {f.dartTo.x * 1.65, f.dartTo.y * 1.95, 0.0};
        wantPitch = clampd(std::atan2(-wantVel.y, std::abs(wantVel.x) + 60.0), 0.15, 0.52);
      } else {
        wantVel = {f.crawlDir * 36.0, clampd((bed - f.pos.y) * 2.6, 18.0, 135.0), 0.0};
        wantPitch = clampd(-0.22 * smooth(6.0, 90.0, bed - f.pos.y), -0.26, 0.0);
      }
      f.vel += (wantVel - f.vel) * ease(kStep, 0.10);
      f.pitch += (wantPitch - f.pitch) * ease(kStep, 0.14);
      f.speed = f.vel.len();
      f.phase = std::fmod(f.phase + kTau * clampd(f.speed / (sp.stride * f.size), 0.6, 3.8) * kStep, kTau);
      f.bend += (clampd(f.yawRate * 0.25, -0.7, 0.7) - f.bend) * ease(kStep, 0.12);
      f.pos.x = clampd(f.pos.x + f.vel.x * kStep, 90.0, kWorldW - 90.0);
      const double lo = band(f.pos.x).first;
      f.pos.y = clampd(f.pos.y + f.vel.y * kStep, lo + 80.0, perchAt(f, f.pos.x));
      // Snap up any pellet reached at the apex of the lunge.
      const Vec3 m = mouth(f);
      for (size_t k = 0; k < pellets_.size(); ++k) {
        if (std::hypot(pellets_[k].x - m.x, pellets_[k].y - m.y) < 12.0 + f.size * 0.15) {
          pellets_.erase(pellets_.begin() + static_cast<std::ptrdiff_t>(k));
          break;
        }
      }
      if (f.dart <= 0) {
        f.gaitMoving = false;
        f.gaitTimer = uni(6.0, 14.0);
      }
      return;
    }

    // Summoned across monitors by game_mode gather(): skim briskly over to the player's monitor, then settle.
    if (f.transit) {
      const auto gs = static_cast<size_t>(game_.screen);
      const double targetX = screenX_[gs] + 0.5 * kScreens[gs].w;
      const double dx = targetX - f.pos.x;
      if (std::abs(dx) < 280.0) {
        f.transit = false;
        f.gaitMoving = false;
        f.gaitTimer = uni(6.0, 14.0);
      } else {
        f.crawlDir = dx >= 0 ? 1.0 : -1.0;
        f.gaitMoving = true;
        f.gaitTimer = 2.0;
      }
    }

    // Alternate 6-14s motionless sand rest (idleBeat = 0.12 Hz) with low horizontal sand-skimming glides (28-48 u/s).
    f.gaitTimer -= kStep;
    if (f.gaitTimer <= 0) {
      f.gaitMoving = !f.gaitMoving;
      if (f.gaitMoving) {
        f.gaitTimer = uni(2.8, 5.4);
        f.cruise = uni(28.0, 48.0);
        if (f.pos.x < 260.0) f.crawlDir = 1.0;
        else if (f.pos.x > kWorldW - 260.0) f.crawlDir = -1.0;
        else if (uni(0, 1) < 0.45) f.crawlDir = -f.crawlDir;
        f.zHome = uni(std::max(sp.zLo, 0.82), std::min(sp.zHi, 0.94));
      } else {
        f.gaitTimer = uni(6.0, 14.0);
      }
    }
    if ((f.crawlDir < 0 && f.pos.x < 120.0) || (f.crawlDir > 0 && f.pos.x > kWorldW - 120.0)) f.crawlDir = -f.crawlDir;

    const double wantYaw = f.crawlDir > 0 ? 0.0 : kPi;
    const double diff = wrapPi(wantYaw - f.yaw);
    const double maxTurn = f.gaitMoving ? sp.turnMax : 0.25;
    f.yawRate += (clampd(diff * 1.9, -maxTurn, maxTurn) - f.yawRate) * ease(kStep, sp.turnTau);
    f.yaw = wrapPi(f.yaw + f.yawRate * kStep);

    const double glideSpeed = f.transit ? 135.0 : (f.gaitMoving ? f.cruise : 0.0);
    // Skim 8-12 units above sand while gliding; settle flush onto sandFloor while resting.
    const double skimLift = f.gaitMoving ? 10.0 + 3.0 * std::sin(t_ * 1.8 + f.id) : 0.0;
    const double yWant = bed - skimLift;
    const double vxWant = std::cos(f.yaw) * glideSpeed * pace(f.pos.z);
    const double dy = yWant - f.pos.y;
    const double vyWant = clampd(dy * (dy > 35.0 ? 1.8 : 4.5), -65.0, 110.0);
    f.vel.x += (vxWant - f.vel.x) * ease(kStep, f.gaitMoving ? 0.28 : 0.18);
    f.vel.y += (vyWant - f.vel.y) * ease(kStep, 0.20);
    f.vel.z = 0;
    if (!f.gaitMoving && std::abs(dy) < 0.5 && std::hypot(f.vel.x, f.vel.y) < 0.6) f.vel = {};

    const double wantPitch = f.gaitMoving ? clampd(std::atan2(-f.vel.y, std::abs(f.vel.x) + 45.0), -0.22, 0.14) : 0.0;
    f.pitch += (wantPitch - f.pitch) * ease(kStep, 0.22);
    f.speed = std::hypot(f.vel.x, f.vel.y);
    const double beatHz = f.gaitMoving ? clampd(f.speed / (sp.stride * f.size), 0.45, 2.2) : sp.idleBeat;
    f.phase = std::fmod(f.phase + kTau * beatHz * kStep, kTau);
    f.bend += ((f.gaitMoving ? clampd(f.yawRate * 0.35, -0.6, 0.6) : 0.0) - f.bend) * ease(kStep, 0.18);

    f.pos.x = clampd(f.pos.x + f.vel.x * kStep, 85.0, kWorldW - 85.0);
    const double lo = band(f.pos.x).first;
    f.pos.y = clampd(f.pos.y + f.vel.y * kStep, lo + 60.0, perchAt(f, f.pos.x));
    const double zRate = f.gaitMoving ? 0.025 : 0.004;
    f.pos.z = clampd(f.pos.z + clampd((f.zHome - f.pos.z) * 0.22, -zRate, zRate) * kStep, sp.zLo, sp.zHi);
  }
  // --- the mermaid -----------------------------------------------------------------------------
  // Puts her on the middle monitor, already under way.
  void summon(double shown) {
    Mermaid& m = mermaid_;
    m = Mermaid{};
    m.present = true;
    m.shown = shown;
    m.course = uni(0, 1) < 0.5 ? -1 : 1;
    m.swell = uni(0, kTau);
    m.side = uni(0, 1) < 0.5 ? -1 : 1;
    Fish& f = m.body;
    f = Fish{};
    f.id = nextFish_++;
    f.size = habitat_->maiden;
    f.cruise = f.speed = kPrincess.vLo * std::pow(f.size / kPrincess.szLo, 0.6);
    m.dive = uni(0.9, 2.6);  // first seen near the viewer
    f.zHome = lerp(kMaidenFar, kMaidenNear, 0.5 + 0.5 * std::sin(m.dive));
    const auto mid = static_cast<size_t>(order_[1]);
    f.pos = {screenX_[mid] + kScreens[mid].w * (0.5 - 0.22 * m.course), 0, f.zHome};
    f.pos.y = mermaidDepth(f.pos.x);
    f.yaw = m.course > 0 ? 0 : kPi;
    f.vel = {m.course * f.speed, 0, 0};
    f.puff = 1 - shown;
  }
  static constexpr double kMaidenFar = 0.34, kMaidenNear = 0.96;
  // Height of her course at x: from just under the sunlit surface down to the crown of the coral.
  double mermaidDepth(double x) const {
    const auto [lo, hi] = band(clampd(x, 0, kWorldW));
    const Fish& f = mermaid_.body;
    const double y = lerp(lo, hi, 0.39 + 0.27 * std::sin(mermaid_.swell) + 0.03 * std::sin(1.7 * mermaid_.swell + 1.1));
    return std::max(lo + 40 + 0.16 * f.size, std::min(y, groundAt(clampd(x, 0, kWorldW), f.pos.z) - 0.22 * drawn(f) - 20));
  }

  // One unhurried body: every wish is a gentle one, and passes through two lags before it moves her.
  void stepMermaid() {
    Mermaid& m = mermaid_;
    Fish& f = m.body;
    m.shown = clampd(m.shown + (mermaid() ? kStep : -kStep) / 1.3, 0, 1);
    f.puff = 1 - m.shown;  // the wire's spare number; her body has no other use for it
    if (m.shown <= 0 && !mermaid()) { m.present = false; return; }
    m.swell = std::fmod(m.swell + kTau / 37.0 * kStep, kTau * 10);  // both sines above close after ten turns
    m.breath = std::fmod(m.breath + kTau / 26.0 * kStep, kTau);

    // --- where to ---
    m.dive = std::fmod(m.dive + kTau / 104.0 * kStep, kTau);
    f.zHome = lerp(kMaidenFar, kMaidenNear, 0.5 + 0.5 * std::sin(m.dive));
    // Past a wall that fills the picture she keeps to the viewer's side; behind smaller rocks she may well go.
    for (const auto& r : habitat_->reefs) {
      const auto s = static_cast<size_t>(r.screen);
      if (!kScreens[s].portrait || r.rx < 280) continue;
      const double away = (screenX_[s] + r.cx - f.pos.x) * m.course;  // still ahead of her while positive
      f.zHome = std::max(f.zHome, lerp(f.zHome, 0.90, smooth(r.rx + 1300, r.rx + 500, away) * smooth(-r.rx - 200, -r.rx, away)));
    }
    if (m.keen > 0) f.zHome = lerp(f.zHome, 0.85, smooth(0, 2, m.keen));  // comes over to look
    double wantX = m.course, wantZ = clampd((f.zHome - f.pos.z) * 3.0, -0.55, 0.55);
    double y = mermaidDepth(f.pos.x + 210 * std::cos(f.yaw));
    const double room = f.size * 1.02;  // she comes about before she leaves the last monitor
    double greet = 0, calm = 0;
    if (m.keen > 0) {
      m.keen -= kStep;
      const double dx = m.lure.x - f.pos.x, dy = m.lure.y - f.pos.y;
      const auto [lo, hi] = band(clampd(m.lure.x, 0, kWorldW));
      // She turns back for it only when it lies well behind her; then she keeps that heading and glides past.
      if (std::abs(dx) > 330) m.course = dx > 0 ? 1 : -1;
      const double near = smooth(760, 300, std::abs(dx));
      y = lerp(y, clampd(m.lure.y + 40, lo + 90, hi - 130), smooth(0, 3, m.keen) * smooth(1900, 700, std::abs(dx)));
      greet = near * smooth(0, 2, m.keen);
      calm = 0.45 * near;
      if (dx * m.course < -60 && std::abs(dx) > 150 && std::abs(dx) < 330 && std::abs(dy) < 700) m.keen = std::min(m.keen, 2.0);  // seen it
    }
    // The edges have the last word.
    if (f.pos.x > kWorldW - room) m.course = -1;
    if (f.pos.x < room) m.course = 1;
    m.greet += (greet - m.greet) * ease(kStep, 1.6);
    wantZ += 0.62 * m.greet * smooth(0.92, 0.82, f.pos.z) + 0.08 * std::sin(m.swell * 1.3 + 0.7);
    const double want = std::atan2(wantZ, wantX);
    const double diff = wrapPi(want - f.yaw);

    // --- heading ---
    if (std::abs(diff) > 1.9 && f.turnLatch == 0) {
      f.turnLatch = std::cos(f.yaw) >= 0 ? (m.side > 0 ? 1 : -1) : (m.side > 0 ? -1 : 1);
      m.side = -m.side;
    }
    if (std::abs(diff) < 1.3) f.turnLatch = 0;
    const double turnMax = kPrincess.turnMax;
    const double rate = f.turnLatch ? f.turnLatch * turnMax : clampd(diff * 0.75, -turnMax, turnMax);
    f.yawRate += (rate - f.yawRate) * ease(kStep, kPrincess.turnTau);
    f.yaw = wrapPi(f.yaw + f.yawRate * kStep);
    const double wantPitch = clampd((f.pos.y - y) / 330.0, -kPrincess.pitchMax, kPrincess.pitchMax);
    f.wanderPitch += (wantPitch - f.wanderPitch) * ease(kStep, 0.8);
    f.pitch += (f.wanderPitch - f.pitch) * ease(kStep, 0.8);

    // --- cadence: kicks up toward the light, glides on the way down and in a moment of poise ---
    const double poise = std::pow(std::max(0.0, std::sin(m.breath)), 3.0);
    const double drive = clampd(1.0 + 0.55 * f.pitch + 0.18 * std::abs(f.yawRate) / turnMax - 0.62 * poise * (1 - 0.6 * std::abs(f.yawRate) / turnMax) - calm, 0.22, 1.35);
    f.effort += (drive - f.effort) * ease(kStep, 1.1);
    f.speed += (f.cruise * lerp(0.42, 1.0, f.effort) - f.speed) * ease(kStep, 1.8);  // water carries her on between kicks
    f.phase = std::fmod(f.phase + kTau * 0.48 * lerp(0.20, 1.0, f.effort) * kStep, kTau);
    f.bend += (clampd(f.yawRate / turnMax * 0.85, -1, 1) - f.bend) * ease(kStep, 0.7);

    // --- integrate ---
    const Vec3 h = heading(f), water = current_.at(f.pos.x, f.pos.y, t_) * 0.18;
    const double k = pace(f.pos.z);
    f.vel = {(h.x * f.speed + water.x + 0.5 * flowAt(f.pos.x, f.pos.y)) * k, (h.y * f.speed + water.y) * k, h.z * f.speed};
    const double roof = band(f.pos.x).first + 24 + 0.12 * f.size;  // her hair stays under the surface
    const double bed = groundAt(f.pos.x, f.pos.z) - 0.17 * drawn(f) - 8;
    if (f.pos.y < roof) f.vel.y += (roof - f.pos.y) * 1.1;
    if (f.pos.y > bed) f.vel.y -= (f.pos.y - bed) * 1.1;
    f.pos.x = clampd(f.pos.x + f.vel.x * kStep, 0, kWorldW);
    f.pos.y += f.vel.y * kStep;
    f.pos.z = clampd(f.pos.z + f.vel.z / kDepthUnits * kStep, 0.32, 0.98);
  }

  // Others make way for her without haste; dolphins fall in beside her for a while.
  void escort(const Fish& f, const Species& sp, Vec3& D) const {
    const Fish& m = mermaid_.body;
    const double dx = f.pos.x - m.pos.x, dy = f.pos.y - m.pos.y, d = std::max(1.0, std::hypot(dx, dy));
    const double body = 0.5 * (f.size + m.size);
    const bool settled = sp.habit == Habit::Lair || sp.habit == Habit::Bottom || sp.habit == Habit::Stream;
    const double part = smooth(body + 90, body * 0.45, d) * mermaid_.shown * (settled ? 0.3 : 1.0) * m.size / (f.size + m.size);
    D += Vec3{dx / d * 0.5, (dy >= 0 ? 1 : -1) * 0.75, f.pos.z > m.pos.z ? 0.3 : -0.3} * (1.5 * part);
    if (habitat_->abyss && f.sp == kDolphin && d < 1100 && curious_ <= 0) {
      const double beside = smooth(1100, 500, d) * mermaid_.shown * (0.5 + 0.5 * std::sin(t_ * 0.11 + f.id * 0.4));
      D = D * (1.0 - 0.35 * beside) + heading(m) * (0.7 * beside);
    }
  }

  // --- the open sea ----------------------------------------------------------------------------
  // The whale's passage: straight through all three monitors, then a wide turn beyond the edge.
  void sweep(Fish& f) {
    const auto& sp = spec(f);
    const bool right = std::abs(f.yaw) < kPi / 2, whale = sp.mode == kCetacean;
    const double beyond = whale ? 260 : 60;  // the mosasaur turns while its tail is still in sight
    if (f.turnLatch == 0) {
      if (right && f.pos.x > kWorldW + beyond) f.turnLatch = 1;
      if (!right && f.pos.x < -beyond) f.turnLatch = -1;
      // One passage leads from the far blue up to the viewer, the next one back into it.
      if (f.turnLatch) f.zHome = f.pos.z < 0.60 ? uni(0.80, sp.zHi) : uni(sp.zLo, 0.42);
      const double drift = clampd((f.zHome - f.pos.z) * 0.10, -0.015, 0.015);
      f.pos.z += drift * kStep;
      const double lean = std::atan2(drift * kDepthUnits, f.cruise);  // and it swims where it is going
      f.wanderYaw = right ? lean : wrapPi(kPi - lean);  // course to keep
    }
    if (f.turnLatch != 0) {
      f.wanderYaw = f.turnLatch > 0 ? kPi : 0;
      if (std::abs(wrapPi(f.wanderYaw - f.yaw)) < 0.5) f.turnLatch = 0;
    }
    const double diff = wrapPi(f.wanderYaw - f.yaw);
    const double rate = f.turnLatch ? f.turnLatch * sp.turnMax : clampd(diff * 0.35, -sp.turnMax, sp.turnMax);
    f.yawRate += (rate - f.yawRate) * ease(kStep, sp.turnTau);
    f.yaw = wrapPi(f.yaw + f.yawRate * kStep);

    const auto [lo, hi] = band(clampd(f.pos.x, 0, kWorldW));
    const double deep = 0.5 * (sp.fracLo + sp.fracHi) + 0.5 * (sp.fracHi - sp.fracLo) * std::sin(t_ * 0.047 + f.id);
    const double climb = clampd((std::min(lerp(lo, hi, deep), lowest(f, clampd(f.pos.x, 0, kWorldW))) - f.pos.y) * 0.10, -15, 15);
    f.vel.y += (climb - f.vel.y) * ease(kStep, 3.0);
    f.speed += (f.cruise * (1.0 - 0.25 * std::abs(f.yawRate) / sp.turnMax) - f.speed) * ease(kStep, whale ? 4.0 : 1.8);
    f.vel.x = std::cos(f.yaw) * f.speed * pace(f.pos.z);
    f.vel.z = 0;
    f.pitch = std::atan2(-f.vel.y, f.speed);
    f.pos.x += f.vel.x * kStep;
    f.pos.y += f.vel.y * kStep;
    f.phase = std::fmod(f.phase + kTau * (whale ? 0.16 : 0.28) * (f.speed / f.cruise) * kStep, kTau);
    f.bend += (clampd(f.yawRate / sp.turnMax, -1, 1) - f.bend) * ease(kStep, 1.2);
  }

  // --- the Cretaceous sea ----------------------------------------------------------------------
  // The whole attack: down below the prey, up at full power, through the surface, and back into the green.
  void pounce(Fish& f) {
    using St = Ambush::St;
    constexpr double kTurn = 0.85;
    Ambush& a = ambush_;
    a.age += kStep;
    const auto next = [&a](St st) { a.st = st; a.age = 0; };
    const bool tall = kScreens[static_cast<size_t>(a.screen)].portrait;

    const double diff = wrapPi((a.dir > 0 ? 0 : kPi) - f.yaw);
    if (std::abs(diff) > 2.0 && f.turnLatch == 0) f.turnLatch = std::cos(f.yaw) >= 0 ? 1 : -1;  // comes about facing the viewer
    if (std::abs(diff) < 0.7) f.turnLatch = 0;
    const double rate = f.turnLatch ? f.turnLatch * kTurn * (1.0 + 0.8 * std::pow(std::sin(f.yaw), 2.0)) : clampd(diff * 1.3, -kTurn, kTurn);
    f.yawRate += (rate - f.yawRate) * ease(kStep, 0.45);
    f.yaw = wrapPi(f.yaw + f.yawRate * kStep);

    const auto [lo, hi] = band(clampd(f.pos.x, 0, kWorldW));
    const double rise = f.pos.y - a.y, aim = std::atan2(rise, std::max(1.0, (a.x - f.pos.x) * a.dir));
    double wantPitch = 0, vWant = f.cruise, tau = 0.8, lean = 0;
    switch (a.st) {
      case St::Idle: return;
      case St::Stalk: {
        const double deep = tall ? 1400 : 1330;
        wantPitch = clampd((f.pos.y - deep) / 380, -0.62, 0.35);
        vWant = f.turnLatch ? 270 : 400;
        if ((a.nextStir -= kStep) <= 0) {
          a.nextStir = uni(0.55, 1.0);
          const double x = a.x + uni(-46, 46);
          moment(Moment::Kind::Prey, x, a.y);
          moment(Moment::Kind::Ripple, x, a.y);
        }
        if (std::abs(diff) < 0.35 && ((aim > 0.62 && f.pos.y > deep - 170) || aim > 1.05 || a.age > 11)) next(St::Surge);
        break;
      }
      case St::Surge: {
        wantPitch = clampd(aim, 0.35, 1.12);
        vWant = 660;
        tau = 0.42;
        const Vec3 m = mouth(f);
        if (m.y > a.y + 34 && a.age < 4.5) break;
        a.x = clampd(m.x, 20, kWorldW - 20);
        a.waves = 3;
        a.nextStir = 0;
        moment(Moment::Kind::Breach, a.x, a.y, true);
        poke(a.x, a.y);
        next(St::Strike);
        break;
      }
      case St::Strike:
        wantPitch = 0.45;
        vWant = 320;
        tau = 0.35;
        if (a.age > 0.6) next(St::Retreat);
        break;
      case St::Retreat: {
        const double left = lerp(lo, hi, tall ? 0.40 : 0.48) - f.pos.y;
        wantPitch = -0.62 * clampd(left / 300, 0, 1);
        if ((a.dir > 0 ? f.pos.x - kWorldW : -f.pos.x) > 60) a.dir = -a.dir;  // comes about beyond the edge
        vWant = 235;
        lean = 0.46 * std::sin(kPi * clampd(a.age / 3.6, 0, 1));
        if (a.age > 1.6 && std::abs(diff) < 0.5 && (left < 70 || a.age > 9)) {
          a = Ambush{};
          f.turnLatch = 0;
        }
        break;
      }
    }
    if (a.waves > 0 && (a.nextStir -= kStep) <= 0) {
      moment(Moment::Kind::Ripple, a.x, a.y, true);
      a.nextStir = 0.24;
      --a.waves;
    }

    a.pitchRate += (clampd((wantPitch - f.pitch) * 3.4, -1.55, 1.55) - a.pitchRate) * ease(kStep, 0.18);
    f.pitch = clampd(f.pitch + a.pitchRate * kStep, -0.8, 1.2);
    f.speed += (vWant - f.speed) * ease(kStep, tau);
    f.vel = heading(f) * f.speed;
    f.vel.z = 0;
    f.pos.x += f.vel.x * kStep;
    f.pos.y += f.vel.y * kStep;
    f.zHome = 0.88;  // the prey struggles near the viewer
    f.pos.z += clampd((f.zHome - f.pos.z) * 0.4, -0.10, 0.10) * kStep;
    f.phase = std::fmod(f.phase + kTau * 0.28 * clampd(f.speed / f.cruise, 1.0, 4.6) * kStep, kTau);
    f.bend += (clampd(f.yawRate / kTurn * 0.75 + lean * a.dir, -1, 1) - f.bend) * ease(kStep, 0.5);
  }

  // Ammonites: neutrally buoyant, they pulse along shell first and bob between two strokes.
  void hover(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    const auto& g = groups_[static_cast<size_t>(f.group)];
    const double own = f.id * 2.399;
    const Vec3 to{g.goal.x + f.offset.x - f.pos.x, g.goal.y + f.offset.y - f.pos.y, 0};
    if (std::abs(to.x) > 130) f.wanderYaw = to.x > 0 ? kPi : 0;  // the arms trail behind
    const double course = f.wanderYaw + (f.wanderYaw > 1 ? -1 : 1) * 0.22 * std::sin(t_ * 0.11 + own);
    const double diff = wrapPi(course - f.yaw);
    f.yawRate += (clampd(diff * 0.8, -sp.turnMax, sp.turnMax) - f.yawRate) * ease(kStep, sp.turnTau);
    f.yaw = wrapPi(f.yaw + f.yawRate * kStep);

    f.phase = std::fmod(f.phase + kTau * (0.40 + 0.04 * std::sin(own)) * kStep, kTau);
    const double jet = std::pow(std::max(0.0, std::sin(f.phase)), 2.0);
    const double vWant = f.cruise * (0.35 + 1.9 * jet) * lerp(0.25, 1.0, smooth(40, 220, std::abs(to.x)));
    f.speed += (vWant - f.speed) * ease(kStep, 0.38);
    const Vec3 water = current_.at(f.pos.x, f.pos.y, t_) * 0.30, room = steer_[i] * 16.0;
    const Vec3 want{-std::cos(f.yaw) * f.speed + water.x + clampd(room.x, -34, 34),
                    clampd(to.y * 0.07, -13, 13) + 8.5 * std::sin(t_ * 0.55 + own) - 7 * jet + water.y + clampd(room.y, -30, 30), 0};
    f.vel += (want - f.vel) * ease(kStep, 0.35);
    const auto [lo, hi] = band(f.pos.x);
    const double half = f.size * sp.height * 0.5;
    if (f.pos.y < lo + half) f.vel.y += (lo + half - f.pos.y) * 1.2 * kStep;
    if (f.pos.y > hi - half * 0.6) f.vel.y -= (f.pos.y - hi + half * 0.6) * 1.2 * kStep;
    if (const double low = lowest(f, f.pos.x); f.pos.y > low) f.vel.y -= (f.pos.y - low) * 1.2 * kStep;
    const double k = pace(f.pos.z);
    f.pos.x = clampd(f.pos.x + f.vel.x * k * kStep, f.size * 0.4, kWorldW - f.size * 0.4);
    f.pos.y += f.vel.y * k * kStep;
    f.pos.z = clampd(f.pos.z + clampd((lerp(f.zHome, g.goal.z, 0.7) - f.pos.z) * 0.2, -0.02, 0.02) * kStep, kFar, kNear);
    f.pitch = f.bend = 0;
  }

  // Nobody stays in the path of a surging mosasaur.
  void scatter(size_t i, Vec3& D) {
    if (!primeval() || (ambush_.st != Ambush::St::Surge && ambush_.st != Ambush::St::Strike)) return;
    const Fish& f = fish_[i];
    for (const auto& m : fish_) {
      if (m.sp != kMosasaurus) continue;
      const double dx = f.pos.x - m.pos.x, dy = f.pos.y - m.pos.y, d = std::max(1.0, std::hypot(dx, dy));
      if (d > 950) return;
      const double near = std::sqrt(1.0 - d / 950);
      D = D * (1.0 - 0.6 * near) + Vec3{dx / d, dy / d * 0.7, 0} * (4.0 * near);
      hunting_[i] = std::max(hunting_[i], near);
      return;
    }
  }

  // --- the planted tank ------------------------------------------------------------------------
  // One fright, one ball: while it is round, and for a while after, nothing more can scare it.
  void inflate(Fish& f) {
    if (f.puffAge >= 0.0 || f.puffCooldown > 0.0) return;
    f.puffFrom = f.puff;
    f.puffAge = 0.001;
    f.puffCooldown = 25.0;
    moment(Moment::Kind::Puff, f.pos.x, f.pos.y);
  }
  static constexpr double kPuffIn = 0.35, kPuffHold = 2.8, kPuffOut = 2.2;
  void breathe(Fish& f) {
    if (f.puffAge < 0) return;
    f.puffAge += kStep;
    const double out = f.puffAge - kPuffIn - kPuffHold;
    f.puff = out <= 0 ? lerp(f.puffFrom, 1.0, smooth(0, kPuffIn, f.puffAge)) : 1.0 - smooth(0, kPuffOut, out);
    if (out >= kPuffOut) { f.puff = 0; f.puffAge = -1; }
  }

  // Outside the planted tank they swim about slim. Only a strike right beside them frightens them; passing
  // tankmates, however large, do not.
  void stepWildPuff() {
    const bool strike = rig_.st == Rig::St::Strike, snap = chase_.pred >= 0 && chase_.lunge >= 0;
    const Vec3 jaws = snap ? mouth(fish_[static_cast<size_t>(chase_.pred)]) : Vec3{};
    for (auto& f : fish_) {
      if (f.away > 0 || !puffable(f)) continue;
      if ((strike && std::hypot(f.pos.x - rig_.x, f.pos.y - rig_.y) < 260) ||
          (snap && std::hypot(f.pos.x - jaws.x, f.pos.y - jaws.y) < 260)) inflate(f);
      breathe(f);
    }
  }

  // Growth, strength and moods before anyone decides where to swim.
  void keepFish() {
    for (auto& f : fish_) {
      const auto k = static_cast<size_t>(f.keep);
      f.size += (tank_.units(k) * f.build - f.size) * ease(kStep, 0.8);
      f.vigor = lerp(0.55, 1.0, smooth(12, 34, tank_.fish[k].health));
      f.urge = 0;
      f.agility = 1;
      breathe(f);
    }
    if (frenzy_ > 0 && (frenzyTick_ -= kStep) <= 0) {
      frenzyTick_ = uni(0.10, 0.22);
      const auto first = std::find_if(fish_.begin(), fish_.end(), [](const Fish& q) { return q.sp == kPiranha; });
      const Fish& f = first[static_cast<std::ptrdiff_t>(uni(0, kAmazonSpecies[kPiranha].count - 0.001))];
      if ( std::hypot(f.pos.x - frenzyAt_.x, f.pos.y - frenzyAt_.y) < 420)
        moment(Moment::Kind::Frenzy, mouth(f).x, mouth(f).y);
    }
  }

  // Habits that take over from ordinary cruising.
  void indulge(size_t i, Vec3& D) {
    Fish& f = fish_[i];
    const auto [lo, hi] = band(f.pos.x);
    const double side = std::cos(f.yaw) >= 0 ? 1 : -1;
    if (f.sp == kPirarucu) {
      // An obligate air breather: it has to come up, whatever else is going on.
      const double top = lo + f.size * 0.27 * 0.5;
      const double ahead = f.pos.x < 420 ? 1 : f.pos.x > kWorldW - 420 ? -1 : side;
      f.airAge += kStep;
      f.breath -= kStep;
      if (f.airing == 0 && f.breath <= std::max(0.0, f.pos.y - top) / 82.0) {  // leaves in time for the way up
        f.airing = 1;
        f.airAge = 0;
      }
      if (f.airing == 1) {
        const double near = smooth(30, 260, f.pos.y - top);
        D = {ahead * lerp(1.0, 0.55, near), lerp(-0.45, -1.2, near), clampd((0.80 - f.pos.z) * 2.0, -0.3, 0.3)};
        f.urge = lerp(80, 138, near) * f.vigor;
        f.agility = 1.5;
        if (f.pos.y < top + 26 || f.airAge > 24) {
          const Vec3 m = mouth(f);
          moment(Moment::Kind::Gulp, m.x, m.y);
          moment(Moment::Kind::Ripple, m.x, m.y - 12);
          f.breath = uni(29, 43);
          f.airing = 2;
          f.airAge = 0;
        }
      } else if (f.airing == 2) {
        const double sink = smooth(0.4, 1.6, f.airAge);
        D = {ahead, lerp(-0.1, 0.62, sink), clampd((f.zHome - f.pos.z) * 2.0, -0.3, 0.3)};
        f.urge = lerp(60, 78, sink) * f.vigor;
        f.agility = 1.2;
        if (f.pos.y > lerp(lo, hi, 0.52) || f.airAge > 11) f.airing = 0;
      }
    } else if (f.sp == kPiranha && frenzy_ > 0) {
      // Everyone darts through the middle of it, each on a rhythm of its own.
      Vec3 at = frenzyAt_;
      double bestD = 900;
      for (const auto& p : pellets_) {
        if (p.food < static_cast<int>(Food::LiveFish)) continue;
        const double d = std::hypot(p.x - f.pos.x, p.y - f.pos.y);
        if (d < bestD) { bestD = d; at = {p.x, p.y, p.z}; }
      }
      if (f.keep >= 0 && bestD < 900) frenzyAt_ += (at - frenzyAt_) * ease(kStep, 1.2);
      const double fury = smooth(0, 2.0, frenzy_), w = f.id * 2.399, reach = bestD < 90 ? 30 : 135;
      const Vec3 aim{at.x + reach * std::cos(t_ * 4.1 + w) - f.pos.x, at.y + reach * 0.7 * std::sin(t_ * 5.3 + w * 1.7) - f.pos.y, 0};
      D = D * (1.0 - 0.7 * fury) + (aim.unit() + Vec3{0, 0, 0.5 * std::sin(t_ * 3.7 + w)}) * (3.2 * fury);
      D.z += clampd((0.86 - f.pos.z) * 5.0, -0.8, 0.8);
      f.urge = lerp(90, 250 + 130 * std::sin(t_ * 6.1 + w), fury) * f.vigor;
      f.agility = 1.0 + 1.3 * fury;
    } else if (f.sp == kPuffer && curious_ > 0 && f.puff < 0.1) {
      const double dx = curio_.x - f.pos.x, dy = curio_.y - f.pos.y, d = std::hypot(dx, dy);
      if (d < 620 && d > 110) D += Vec3{dx / d, dy / d, 0} * 1.6;
    }
  }

  // Dolphins, seals, and ichthyosaurs before them, cannot leave a ripple alone: they race over, circle it and lose interest again.
  void play(size_t i, Vec3& D) {
    if (curious_ <= 0) return;
    const Fish& f = fish_[i];
    const std::string_view key = spec(f).key;
    const bool playful = key == "dolphin" || key == "seal" || key == "beluga" || (primeval() && f.sp == kIchthyosaurus);
    if (!playful) return;
    const double own = f.id * 1.047;
    const Vec3 to{curio_.x + 210 * std::cos(t_ * 1.1 + own) - f.pos.x, curio_.y + 120 * std::sin(t_ * 1.1 + own) - f.pos.y, 0};
    const double d = to.len(), keen = smooth(0, 1.5, curious_) * smooth(2600, 1500, d);
    D = D * (1.0 - 0.45 * keen) + to.unit() * (2.4 * keen);
    hunting_[i] = std::max(hunting_[i], 0.75 * keen);
  }

  static Vec3 heading(const Fish& f) {
    const double c = std::cos(f.pitch);
    return {c * std::cos(f.yaw), -std::sin(f.pitch), c * std::sin(f.yaw)};
  }

  void guide(size_t i) {
    Fish& f = fish_[i];
    const auto& sp = spec(f);
    if (sp.habit == Habit::BaitBall) { guideBaitBall(i); return; }
    if (chase_.pred == static_cast<int>(i)) { runDown(i); return; }
    Vec3 D = steer_[i] + heading(f) * 0.55;

    // Periodic bait-ball raid: one suzuki or hiramasa cleaves right through baitBall_.center at cruise * 1.85.
    if (baitBall_.active && baitBall_.raidLeft > 0 && baitBall_.raider == static_cast<int>(i)) {
      const Vec3 target = baitBall_.passedCenter
                              ? Vec3{clampd(baitBall_.center.x + baitBall_.raidDir.x * 360.0, 140.0, kWorldW - 140.0),
                                     baitBall_.center.y + baitBall_.raidDir.y * 190.0,
                                     clampd(baitBall_.center.z + baitBall_.raidDir.z * 0.16, sp.zLo, sp.zHi)}
                              : baitBall_.center;
      const Vec3 toBall{target.x - f.pos.x, target.y - f.pos.y, (target.z - f.pos.z) * (kDepthUnits * 0.7)};
      const Vec3 dir = toBall.unit();
      Vec3 attack{dir.x * 3.6, dir.y * 3.2, clampd((target.z - f.pos.z) * 5.0, -1.2, 1.2)};
      const auto [lo, hi] = band(f.pos.x);
      const double half = f.size * sp.height * 0.5;
      if (f.pos.y < lo + half + 16) attack.y += 2.4;
      if (f.pos.y > std::min(hi - half - 16, lowest(f, f.pos.x))) attack.y -= 2.4;
      f.urge = f.cruise * 1.85;
      f.agility = 2.1;
      hunting_[i] = 1.0;
      steer_[i] = steer_[i] * 0.25 + attack;
      return;
    } else if (baitBall_.active && ((predatorBits_ >> static_cast<unsigned>(f.sp)) & 1u) && !f.transit &&
               game_.spooked != static_cast<int>(i)) {
      f.urge = 0;
      f.agility = 1.0;
    }

    // Roaming goal shared by the group, with a personal station around it.
    const auto& g = groups_[static_cast<size_t>(f.group)];
    Vec3 toGoal{g.goal.x + f.offset.x - f.pos.x, std::min(g.goal.y + f.offset.y, lowest(f, f.pos.x)) - f.pos.y, 0};
    if (river()) { station(f, sp, toGoal); f.ahead = toGoal.x * upstream(); }
    const double goalDist = f.goalDist = toGoal.len();
    if (f.transit) {
      f.urge = game_.on ? 330 : 135;  // the player is waiting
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
    const double yTop = lo + half * 0.6, yBot = std::min(hi - half * 0.5, lowest(f, ax));
    if (ay < yTop) D.y += 2.4 * std::min(1.6, (yTop - ay) / 90.0);
    if (ay > yBot) D.y -= 2.4 * std::min(1.6, (ay - yBot) / 90.0);
    if (sp.lane) {
      const double from = lerp(lo, hi, sp.fracLo), to = lerp(lo, hi, sp.fracHi);
      if (ay < from) D.y += 1.8 * std::min(1.5, (from - ay) / 60.0);
      if (ay > to) D.y -= 1.8 * std::min(1.5, (ay - to) / 60.0);
    }

    // Where in depth it wants to be: the group's goal, its own preference, and a slow wander of its own.
    const double z = f.pos.z, middle = 0.5 * (kReefBack + kReefFront);
    double zWant = lerp(f.zHome, g.goal.z, 0.65) + f.offset.z * 0.5 + 0.06 * std::sin(t_ * 0.071 + f.id * 2.399);

    // Reef: pass behind the mass or in front of it, never through it.
    const double clear = half + 26;
    for (const auto& r : habitat_->reefs) {
      if (sp.habit == Habit::Lair || sp.habit == Habit::Bottom) break;  // at home among the rocks
      const auto s = static_cast<size_t>(r.screen);
      const double cx = screenX_[s] + r.cx;
      const double ex = (ax - cx) / (r.rx + clear), ey = (ay - r.cy) / (r.ry + clear);
      const double q = std::sqrt(ex * ex + ey * ey);
      if (q > 1.25) continue;
      const double in = smooth(1.25, 0.75, q);
      if (in > 0.3) zWant = z < middle ? std::min(zWant, kReefBack - 0.02) : std::max(zWant, kReefFront + 0.02);
      if (sp.habit == Habit::Stream) continue;
      const double inside = in * smooth(kReefBack - 0.03, kReefBack + 0.05, z) * smooth(kReefFront + 0.03, kReefFront - 0.05, z);
      D.x += ex / std::max(0.05, q) * inside * 0.9;
      D.y += ey / std::max(0.05, q) * inside * (kScreens[s].portrait ? 0.3 : 1.2);
      // picard's wall hides whatever is behind it: nobody stays there for long, the open water is on its other side.
      if (kScreens[s].portrait && r.rx >= 280 && z < middle) D.x -= 1.3 * in;
    }

    zWant = clampd(zWant, sp.zLo, sp.zHi);
    D.z = D.z * 0.55 + clampd((zWant - z) * 4.0, -0.9, 0.9);
    if (giant(f)) D.z *= 0.45;  // giants change depth slowly and keep showing their flanks

    // White water over the rocks: some of them come up to its edge to pick at what it washes loose.
    if (white_ > 0.35 && toTheFoam(f)) {
      const double foam = lo + 70 + 210 * std::fmod(f.id * 0.61803398875, 1.0), keen = smooth(0.30, 0.50, white_);
      D.y = D.y * (1.0 - 0.8 * keen) + clampd((foam - f.pos.y) / 110.0, -1, 1) * 3.4 * keen;
      hunting_[i] = std::max(hunting_[i], 0.45 * keen);
    }

    hunt(i, D);
    if (const double burst = scatterFrom(f, D); burst > 0) hunting_[i] = std::max(hunting_[i], burst);
    if (raising()) indulge(i, D);
    else {
      play(i, D);
      if (primeval()) scatter(i, D);
    }

    if (mermaid_.present && !settling_) escort(f, sp, D);

    // Nobody lingers near a big fish that is about to strike or fighting for its life.
    if (rig_.active() && rig_.taker >= 0 && !rig_.freed() && (rig_.st != Rig::St::Dropping || rig_.age > 1.1)) {
      const Fish& k = fish_[static_cast<size_t>(rig_.taker)];
      // Keep clear of it and of the spot it is staring at. A rising trout frightens nobody.
      const bool trout = rig_.lure == Lure::DryFly;
      const double fear = game_.on ? (rig_.on() ? 260 : 120) : trout ? (rig_.on() ? 230 : 120) : sp.habit == Habit::Bottom ? 260 : rig_.fly() ? 470 : 640;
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
      toGoal.y = std::min(lowest(f, f.pos.x), band(f.pos.x).second + 6) - f.pos.y;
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
      const double liking = (!raising() || p.food < 0) ? 1.0 : kBreeds[static_cast<size_t>(f.sp)].taste[static_cast<size_t>(p.food)];
      if (liking <= 0 || (sp.lane && p.y > lerp(band(p.x).first, band(p.x).second, sp.fracHi) + 50)) continue;
      if (f.chew <= 0 && d < 9 + f.size * 0.13) {  // gulp
        f.chew = uni(0.5, 1.1);
        if (p.floats && t_ - lastRise_ > 0.45) {  // a sip leaves a ring on the surface
          lastRise_ = t_;
          moment(Moment::Kind::Ripple, p.x, p.y);
        }
        if (p.food >= 0) {
          tank_.nourish(static_cast<size_t>(f.keep), static_cast<Food>(p.food), 1.0, 0.5);
          if (p.y < band(p.x).first + 130 && t_ - lastRise_ > 0.35) {  // a strike at the surface
            lastRise_ = t_;
            moment(Moment::Kind::Ripple, p.x, p.y);
          }
        }
        pellets_.erase(pellets_.begin() + static_cast<std::ptrdiff_t>(k));
        f.satiety += f.size > 160 ? 0.35 : 1.0;
        f.speed = std::min(f.speed * 1.12, f.cruise * sp.sprint);
        return;
      }
      // Different fish favour different pellets, so the group fans out instead of stacking up.
      const double taste = 1.0 + 0.35 * std::fmod(static_cast<double>(f.id * 37 + p.id * 17), 11.0) / 11.0;
      const double score = p.food < 0 ? d * taste : d * taste / liking;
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
    if (raising() && (f.sp == kArowana || f.sp == kBarramundi) && d < 520) {
      // The ambush: one explosive dash, as soon as the prey is lined up.
      const double align = clampd((h.x * dx + h.y * dy) / (d + 1), 0, 1);
      f.urge = lerp(f.cruise, 470, align * align * smooth(0.1, 0.6, hunger)) * f.vigor;
      f.agility = 1.7;
    }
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
    const double brisk = zest();
    double maxTurn = sp.turnMax * (1.0 + 0.55 * hunt) * f.agility * lerp(0.93, 1.07, brisk);
    if (giant(f)) maxTurn *= 1.0 + 1.3 * std::pow(std::sin(f.yaw), 2.0);  // whips round once it has begun to turn
    if (std::abs(diff) > 2.0 && f.turnLatch == 0) {
      // Swing toward whichever side has open water; schools share one side.
      const double mid = 0.5 * (sp.zLo + sp.zHi);
      int side = f.pos.z > mid + 0.06 ? -1 : f.pos.z < mid - 0.06 ? 1 : groups_[static_cast<size_t>(f.group)].turnBias;
      if (sp.count > 8) side = groups_[static_cast<size_t>(f.group)].turnBias;
      if (sp.mode == kRajiform) side = 1;  // mantas bank toward the glass and show their spread wings
      f.turnLatch = sp.habit == Habit::BaitBall ? (baitBall_.swirlSign > 0 ? -1 : 1) : (std::cos(f.yaw) >= 0 ? side : -side);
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
    double vWant = f.cruise * lerp(0.90, 1.10, brisk) * lerp(1.0, sp.sprint, clampd(hunt, 0, 1)) * (1.0 - 0.26 * std::min(1.0, turning));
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
    if (raising()) {
      if (f.sp == kPuffer) vWant *= lerp(0.40, 1.0, std::max(hunt, smooth(60, 380, f.goalDist))) * (1.0 - 0.72 * f.puff);
      vWant *= f.vigor;
    } else if (puffable(f) && f.puff > 0) {
      vWant *= 1.0 - 0.72 * f.puff;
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
    const double k = pace(f.pos.z);
    f.vel = {(h.x * f.speed + water.x * drift + flow) * k, (h.y * f.speed + water.y * drift) * k, h.z * f.speed};
    const auto [lo, hi] = band(f.pos.x);
    const double half = f.size * sp.height * 0.5;
    // Soft walls: only the part of the motion that leads further out is damped.
    if (f.pos.y < lo + half * 0.3 && f.vel.y < 60) f.vel.y += (lo + half * 0.3 - f.pos.y) * 1.2;
    // A fish that is after a bait on the bottom follows it down there.
    const bool dives = rig_.taker == static_cast<int>(i) && reachesDown();
    const double low = dives ? lowest(f, f.pos.x) + 10 : std::min(hi - half * 0.2, lowest(f, f.pos.x));
    if (f.pos.y > low && f.vel.y > -60) f.vel.y -= (f.pos.y - low) * 1.6;
    if (sp.lane) {  // surface hunters stay under the surface, also while they change monitors
      const double from = lerp(lo, hi, sp.fracLo), to = lerp(lo, hi, sp.fracHi);
      if (f.pos.y < from + 12) f.vel.y += (from + 12 - f.pos.y) * 2.2;
      if (f.pos.y > to - 12) f.vel.y -= (f.pos.y - to + 12) * 2.2;
    }
    if (puffable(f) && f.puff > 0) f.vel.y -= 13 * f.puff;  // a ball full of water bobs upward, helplessly
    f.vel.y = clampd(f.vel.y, -220, 220);
    f.pos.x += f.vel.x * kStep;
    f.pos.y += f.vel.y * kStep;
    f.pos.x = clampd(f.pos.x, -f.size * 0.75, kWorldW + f.size * 0.75);
    const double nz = f.pos.z + f.vel.z / kDepthUnits * kStep;
    f.pos.z = clampd(nz, kFar, kNear);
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
  std::vector<double> flockDraw_;
  std::vector<Vec3> flockHead_;
  BaitBall baitBall_;
  int baitSp_ = -1;
  uint32_t predatorBits_ = 0;
  std::vector<uint8_t> traits_;  // per species of the habitat: Trait
  Chase chase_;
  Lure lure_ = kHabitats[0].lure;  // on the angler's line, or on the player's
  double tidePhase_ = 0.16;  // 0 low water .. 0.5 high water .. 1
  double act_ = 1, white_ = 0;  // this step's Tide::act and Tide::sarashi
  double surgeTimer_ = 5, surgeAge_ = 99, surgePeak_ = 0;  // the next set of waves, and the last one
  int surges_ = 0;
  Tank tank_;
  bool saveDue_ = false;
  double saveTimer_ = 15;
  bool settling_ = false;    // finding formations before the habitat is shown
  Vec3 curio_;               // the last place somebody touched, and for how long it stays interesting
  double curious_ = 0;
  double frenzy_ = 0, frenzyTick_ = 0;  // seconds of feeding frenzy left; until its next burst of bubbles
  Vec3 frenzyAt_;
  Mermaid mermaid_;
  std::array<bool, kHabitats.size()> mermaidIn_{};  // wanted, per habitat
  Ambush ambush_;
  double ambushTimer_ = 1e9;  // seconds until the mosasaur's next attack
  Game game_;
  CatchLog log_;
};

// ---------------------------------------------------------------------------------------------
// Simulation <-> network hand-off
// ---------------------------------------------------------------------------------------------
using Payload = std::shared_ptr<const std::string>;
struct Event { Payload data; bool droppable; };

// Where the raised tank is remembered between runs. Trouble with the disk never stops the show.
class StateFile {
 public:
  explicit StateFile(fs::path path) : path_(std::move(path)) {}

  void load(World& world) const {
    std::error_code ec;
    if (!fs::exists(path_, ec)) return;  // first run
    std::string text;
    if (fs::is_regular_file(path_, ec) && fs::file_size(path_, ec) < 256 * 1024) {
      std::ifstream in(path_, std::ios::binary);
      text.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    }
    if (world.restore(text)) return;
    fs::path aside = path_;
    aside += ".corrupt";
    fs::rename(path_, aside, ec);
    std::fprintf(stderr, "%s is not a saved tank: starting with juveniles, the file is kept as %s\n", path_.c_str(), aside.c_str());
  }
  // Written beside the old file and moved over it, so a crash leaves one of the two intact.
  void save(const std::string& text) {
    fs::path fresh = path_;
    fresh += ".tmp";
    bool ok = false;
    {
      std::ofstream out(fresh, std::ios::binary | std::ios::trunc);
      out << text;
      out.close();
      ok = !out.fail();
    }
    std::error_code ec;
    if (ok) fs::rename(fresh, path_, ec);
    ok = ok && !ec;
    if (!ok && !warned_) std::fprintf(stderr, "cannot save the tank to %s (set AQUARIUM_STATE_PATH)\n", path_.c_str());
    warned_ = !ok;
  }

 private:
  fs::path path_;
  bool warned_ = false;
};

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
  using K = Moment::Kind;
  if (m.kind == K::FlyTake || m.kind == K::Prey || m.kind == K::DragRun || m.kind == K::Predation) { o += "\"big\":"; o += m.big ? "true" : "false"; o += ','; }
  o += "\"wx\":"; putNum(o, m.x, 1);
  o += ",\"wy\":"; putNum(o, m.y, 1);
  if (m.kind == Moment::Kind::Ripple && m.big) o += ",\"power\":2.4";  // a shock wave
  o += ",\"t\":"; putNum(o, m.t, 3);
  if (m.kind == K::FeedingShow) o += ",\"big\":true";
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
      case Moment::Kind::Gulp: hub.outbox.push_back({sse("tank", momentJson(m, "gulp")), false}); break;
      case Moment::Kind::Frenzy: hub.outbox.push_back({sse("tank", momentJson(m, "frenzy")), false}); break;
      case Moment::Kind::Puff: hub.outbox.push_back({sse("tank", momentJson(m, "puff")), false}); break;
      case Moment::Kind::WaterChange: hub.outbox.push_back({sse("tank", momentJson(m, "water_change")), false}); break;
      case Moment::Kind::Prey: hub.outbox.push_back({sse("fishing", momentJson(m, "mosasaurus_prey")), false}); break;
      case Moment::Kind::Breach: hub.outbox.push_back({sse("fishing", momentJson(m, "mosasaurus_strike")), false}); break;
      case Moment::Kind::BaitPanic: hub.outbox.push_back({sse("fishing", momentJson(m, "bait_panic")), false}); break;
      case Moment::Kind::HookOut: hub.outbox.push_back({sse("fishing", momentJson(m, "hook_out")), false}); break;
      case Moment::Kind::DragRun: hub.outbox.push_back({sse("fishing", momentJson(m, "drag_run")), false}); break;
      case Moment::Kind::Predation: hub.outbox.push_back({sse("fishing", momentJson(m, "predation")), false}); break;
      case Moment::Kind::FeedingShow: hub.outbox.push_back({sse("tank", momentJson(m, "feeding_show")), false}); break;
      case Moment::Kind::BaitRaid: hub.outbox.push_back({sse("tank", momentJson(m, "bait_raid")), false}); break;
    }
  }
  return true;
}

void simulate(Hub& hub, StateFile& file) {
  auto next = Clock::now();
  uint64_t tick = 0;
  const auto step = std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(kStep));
  while (!gStop.load(std::memory_order_relaxed)) {
    next += step;
    std::this_thread::sleep_until(next);
    // After sleep/suspend, resume from now instead of fast-forwarding.
    if (Clock::now() - next > std::chrono::milliseconds(250)) next = Clock::now();
    bool notify = false;
    std::optional<std::string> save;
    {
      std::lock_guard lock(hub.mtx);
      hub.world.step();
      save = hub.world.takeSave();
      notify = publishMoments(hub);
      if (++tick % 2 == 0 && hub.viewers.load(std::memory_order_relaxed) > 0) {
        hub.outbox.push_back({sse("frame", hub.world.frameJson()), true});
        notify = true;
      }
    }
    if (notify) hub.wake();
    if (save) file.save(*save);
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
#ifdef AQUARIUM_EMBEDDED
      if (fds[1].revents & (POLLERR | POLLHUP | POLLNVAL)) break;  // iOS took the socket while the app slept: the app starts anew
#endif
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
    // "type" and "x"/"y" are accepted next to the original "action" and "wx"/"wy".
    std::string_view act = req->text("action");
    if (act.empty()) act = req->text("type");
    const auto coordinate = [&](const char* name, const char* old, double fallback, double hi) {
      return clampd(req->number(name, req->number(old, fallback)), 0, hi);
    };
    const double px = coordinate("x", "wx", kWorldW / 2, kWorldW), py = coordinate("y", "wy", 700, kWorldH);
    const bool placed = (req->get("x") || req->get("wx")) && (req->get("y") || req->get("wy"));
    const bool garbled = std::any_of(req->obj.begin(), req->obj.end(), [](const auto& field) {
      return (field.first == "x" || field.first == "y") && field.second.type != Json::T::Num;
    });
    std::string error, reply;
    std::string_view status = "400 Bad Request";
    {
      std::lock_guard lock(hub_.mtx);
      World& w = hub_.world;
      bool changed = false, care = false, played = false;
      const auto ripple = [&](bool fright = true) {
        w.poke(px, py, fright);
        std::string r = "{\"t\":";
        putNum(r, w.time(), 3);
        r += ",\"wx\":"; putNum(r, px, 1);
        r += ",\"wy\":"; putNum(r, py, 1);
        r += '}';
        hub_.outbox.push_back({sse("ripple", r), false});
      };
      if (garbled) {
        error = "x and y must be numbers";
      } else if (act == "feed") {
        w.feed(px, py);
        ripple(false);  // food frightens nobody
      } else if (act == "ripple") {
        ripple();
      } else if (act == "feed_type") {
        const auto it = std::find(kFoods.begin(), kFoods.end(), req->text("food"));
        if (it != kFoods.end()) {
          w.serve(static_cast<Food>(it - kFoods.begin()), px, py);
          if (w.raising()) ripple(false);
          care = true;
        } else error = "food must be pellet, krill, live_fish or squid";
      } else if (act == "water_change") {
        w.changeWater();
        care = true;
      } else if (act == "clean_filter") {
        w.cleanFilter();
        care = true;
      } else if (act == "set_heater") {
        const Json* temp = req->get("temp");
        if (temp && temp->type == Json::T::Num && std::isfinite(temp->num)) { w.setHeater(temp->num); care = true; }
        else error = "temp must be a number";
      } else if (act == "toggle_aeration") {
        w.toggleAeration();
        care = true;
      } else if (act == "reset_raising") {
        w.resetRaising();
        care = true;
      } else if (act == "puff") {  // the puffer / harisenbon nearest to the point, or all of them
        if (!w.hasPuffable()) { status = "409 Conflict"; error = "no pufferfish in this habitat"; }
        else { placed ? w.startleNearest(px, py) : w.startle(px, py, 1e9); if (w.raising()) care = true; }
      } else if (act == "lighting") {
        if (w.setLighting(req->text("lighting"))) changed = true;
        else error = "unknown lighting";
      } else if (act == "habitat") {
        if (w.setHabitat(req->text("habitat"))) changed = true;
        else error = "unknown habitat";
      } else if (act == "sound") {
        if (w.setSound(req->text("sound"))) changed = true;
        else error = "unknown sound";
      } else if (act == "mermaid") {  // without "enabled": the other way round
        const Json* on = req->get("enabled");
        if (on && on->type != Json::T::Bool) error = "enabled must be true or false";
        else { w.setMermaid(on ? on->num > 0 : !w.mermaid()); changed = true; }
      } else if (act.starts_with("game_")) {
        played = true;
        error = play(w, act, *req, status);
        if (error.empty()) {
          publishMoments(hub_);
          changed = act == "game_mode";
        }
      } else if (act == "feeding_show") {
        w.feedingShow();
        publishMoments(hub_);
        care = w.raising();
      } else if (act == "cast_lure" || act == "cast_fly" || act == "drop_squid") {  // three names for one rod
        const std::string_view why = w.cast();
        if (why.empty()) publishMoments(hub_);
        else { status = "409 Conflict"; error = why; }
      } else if (act == "set_lure") {
        const Json* name = req->get("lure");
        if (name && name->type == Json::T::Str && w.setLure(name->str)) changed = true;
        else error = "this habitat is not fished with that lure";
      } else if (act == "cycle_lure") {
        if (w.cycleLure()) changed = true;
        else { status = "409 Conflict"; error = "nobody fishes in this habitat"; }
      } else if (act == "set_tide") {
        if (w.setTide(req->text("tide"))) changed = true;
        else error = "tide must be rising_fast, high_slack, falling_fast or low_slack";
      } else if (act == "cycle_tide") {
        w.cycleTide();
        changed = true;
      } else if (act == "mosasaurus_hunt") {
        if (w.ambush()) publishMoments(hub_);
        else {
          status = "409 Conflict";
          error = w.primeval() ? "the mosasaur is already hunting" : "no mosasaur in this habitat";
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
        reply += "\",\"mermaid\":";
        reply += w.mermaid() ? "true" : "false";
        reply += ",\"lure\":\"";
        reply += w.lure();
        reply += "\",\"tide\":";
        w.putTide(reply);
        reply += ",\"rig\":\"";
        reply += w.rigState();
        reply += '"';
        if (w.primeval()) { reply += ",\"hunt\":\""; reply += w.ambushState(); reply += '"'; }
        if (care) { reply += ",\"raising\":"; w.putRaising(reply); }
        if (played) {
          reply += ",\"game\":"; w.putGame(reply);
          reply += ','; w.putRecords(reply);
        }
        reply += '}';
      }
    }
    if (!error.empty())
      return respond(c, status, "application/json", "{\"ok\":false,\"error\":\"" + error + "\"}");
    respond(c, "200 OK", "application/json", std::move(reply));
  }

  // The actions of the fishing game. Returns what is wrong with the request, or nothing.
  std::string play(World& w, std::string_view act, const Json& req, std::string_view& status) const {
    const auto now = [&status](std::string_view why) {  // understood, but not possible at this moment
      if (!why.empty()) status = "409 Conflict";
      return std::string(why);
    };
    const auto flag = [&req](const char* key) -> std::optional<bool> {
      const Json* v = req.get(key);
      if (!v || v->type != Json::T::Bool) return std::nullopt;
      return v->num > 0;
    };
    const auto numeric = [&req](const char* key, bool needed) {
      const Json* v = req.get(key);
      return v ? v->type == Json::T::Num && std::isfinite(v->num) : !needed;
    };
    if (act == "game_mode") {
      const auto on = flag("enabled");
      if (!on) return "enabled must be true or false";
      int screen = 2;
      if (req.get("screen")) {
        const auto it = std::find_if(kScreens.begin(), kScreens.end(), [&](const ScreenDef& s) { return s.name == req.text("screen"); });
        if (it == kScreens.end()) return "screen must be spock, scotty or picard";
        screen = static_cast<int>(it - kScreens.begin());
      }
      #ifdef AQUARIUM_EMBEDDED
      w.setGame(*on, screen, true);  // the only viewer is the player, whose screen has just changed
#else
      w.setGame(*on, screen, hub_.viewers.load() == 0);
#endif
      return "";
    }
    if (act == "game_cast") {
      if (!numeric("nx", false) || !numeric("ny", false)) return "nx and ny must be numbers";
      return now(w.gameCast(req.number("nx", 0.5), req.number("ny", 0.45)));
    }
    if (act == "game_hookset") return now(w.gameHookset());
    if (act == "game_reel") {
      const auto on = flag("reeling");
      if (!on) return "reeling must be true or false";
      return now(w.gameReel(*on));
    }
    if (act == "game_drag") {
      if (!numeric("drag", true)) return "drag must be a number";
      return now(w.gameDrag(req.number("drag", 0.55)));
    }
    if (act == "game_cancel") return now(w.gameCancel());
    if (act == "game_records") return "";
    return "unknown action";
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
        {".svg", "image/svg+xml"}, {".ico", "image/x-icon"}, {".woff2", "font/woff2"},
        {".glb", "model/gltf-binary"}};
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

int openListener(uint16_t port, in_addr_t address = INADDR_ANY) {
  const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  const int on = 1;
  ::setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(address);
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

#ifndef AQUARIUM_EMBEDDED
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
#else
// Everything one run of the embedded engine owns; destroyed only after both threads have ended.
struct Embedded {
  Hub hub;
  StateFile file;
  fs::path root;
  int listener = -1;
  std::array<int, 2> pipe{-1, -1};
  std::thread sim, net;

  Embedded(uint32_t seed, const char* state) : hub(seed), file(state) {}
  Embedded(const Embedded&) = delete;
  Embedded& operator=(const Embedded&) = delete;
  ~Embedded() {
    for (int fd : {listener, pipe[0], pipe[1]}) if (fd >= 0) ::close(fd);
  }
  void stop() {
    gStop.store(true);
    hub.wake();
    if (net.joinable()) net.join();
    if (sim.joinable()) sim.join();
    if (const auto save = hub.world.takeSave(true)) file.save(*save);
  }
};
std::mutex gEmbeddedMtx;
std::unique_ptr<Embedded> gEmbedded;
int gEmbeddedPort = 0;
#endif

}  // namespace

#ifdef AQUARIUM_EMBEDDED
// Serves web_dir and the simulation on 127.0.0.1. Returns the port, or -1. While it already runs, returns its port.
extern "C" int aquarium_start_embedded(int preferred_port, const char* web_dir, const char* state_path) {
  const std::lock_guard lock(gEmbeddedMtx);
  if (gEmbedded) return gEmbeddedPort;
  if (!web_dir || !*web_dir || !state_path || !*state_path || preferred_port < 0 || preferred_port > 65535) return -1;
  try {
    std::signal(SIGPIPE, SIG_IGN);
    std::error_code ec;
    const fs::path root = fs::canonical(web_dir, ec);
    if (ec || !fs::is_directory(root, ec)) return -1;

    auto run = std::make_unique<Embedded>(std::random_device{}(), state_path);
    run->root = root;
    run->listener = openListener(static_cast<uint16_t>(preferred_port), INADDR_LOOPBACK);
    if (run->listener < 0 && preferred_port != 0) run->listener = openListener(0, INADDR_LOOPBACK);
    if (run->listener < 0) return -1;
    sockaddr_in bound{};
    socklen_t size = sizeof bound;
    if (::getsockname(run->listener, reinterpret_cast<sockaddr*>(&bound), &size) != 0) return -1;
    if (::pipe(run->pipe.data()) != 0) return -1;
    for (int fd : run->pipe) { ::fcntl(fd, F_SETFL, O_NONBLOCK); ::fcntl(fd, F_SETFD, FD_CLOEXEC); }
    run->hub.wakeFd = run->pipe[1];
    run->file.load(run->hub.world);

    gStop.store(false);
    Embedded& r = *run;
    try {
      r.sim = std::thread(simulate, std::ref(r.hub), std::ref(r.file));
      r.net = std::thread([&r] { Server(r.hub, r.root, r.listener, r.pipe[0]).run(); });
    } catch (...) {
      r.stop();
      return -1;
    }
    gEmbeddedPort = ntohs(bound.sin_port);
    gEmbedded = std::move(run);
    return gEmbeddedPort;
  } catch (...) {
    return -1;
  }
}

// Ends both threads, saves the state and frees everything. Harmless when nothing runs.
extern "C" void aquarium_stop_embedded(void) {
  const std::lock_guard lock(gEmbeddedMtx);
  if (!gEmbedded) return;
  gEmbedded->stop();
  gEmbedded.reset();
  gEmbeddedPort = 0;
}
#else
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

  const char* state = std::getenv("AQUARIUM_STATE_PATH");
  StateFile file(state && *state ? state : "./aquarium_raising_state.json");
  Hub hub(seed);
  file.load(hub.world);
  hub.wakeFd = wake[1];
  std::printf("Fleet aquarium (C++20, 60 Hz sim / 30 Hz SSE) on http://0.0.0.0:%u - %zu creatures, web: %s\n",
              static_cast<unsigned>(port), hub.world.fishCount(), root.c_str());
  std::fflush(stdout);

  std::thread sim(simulate, std::ref(hub), std::ref(file));
  Server(hub, root, listener, wake[0]).run();
  gStop.store(true);
  sim.join();
  if (const auto save = hub.world.takeSave(true)) file.save(*save);
  ::close(listener);
  ::close(wake[0]);
  ::close(wake[1]);
  return 0;
}
#endif
