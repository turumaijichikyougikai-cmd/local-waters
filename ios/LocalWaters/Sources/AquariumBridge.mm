#import "AquariumBridge.h"

extern "C" int aquarium_start_embedded(int preferred_port, const char *web_dir, const char *state_path);
extern "C" void aquarium_stop_embedded(void);

@implementation AquariumBridge

+ (NSInteger)startWithPreferredPort:(NSInteger)port webDirectory:(NSString *)web statePath:(NSString *)state {
  return aquarium_start_embedded(static_cast<int>(port), web.fileSystemRepresentation, state.fileSystemRepresentation);
}

+ (void)stop {
  aquarium_stop_embedded();
}

@end
