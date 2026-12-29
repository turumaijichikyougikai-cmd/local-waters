// Bridging header: the embedded C++20 aquarium engine, as seen from Swift.
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface AquariumBridge : NSObject

/// Starts the engine on 127.0.0.1 and returns its port, or -1. Blocks briefly while the fish find their places.
/// If the preferred port is taken, another one is chosen. While the engine runs, its port is returned again.
+ (NSInteger)startWithPreferredPort:(NSInteger)port webDirectory:(NSString *)web statePath:(NSString *)state
    NS_SWIFT_NAME(start(preferredPort:webDirectory:statePath:));

/// Saves the state and stops. Safe at any time.
+ (void)stop;

@end

NS_ASSUME_NONNULL_END
