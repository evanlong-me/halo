// Ultra-low-latency synthesized UI & tactile sound effects daemon for Halo.
// Runs invisibly in the background, pre-renders refined minimalist macOS acoustic
// micro-sounds into memory at 48 kHz Float32 stereo, and plays them via a pooled
// AVAudioEngine (<3ms latency, polyphonic, zero disk audio files).
//
// Stdin (NDJSON):
//   {"cmd":"play","sound":"send"|"back"|"confirm"|"click"|"point"|"ptt_start"|"ptt_stop"|"call_start"|"call_end"|"done"|"stop"|"error"}
//   {"cmd":"quit"}

#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <math.h>
#import <stdio.h>

static const double kSampleRate = 48000.0;
#define PLAYER_POOL_SIZE 6

static inline float clampF(float v, float lo, float hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

// Soft warm harmonic tone with smooth attack and exponential decay
static void addTone(
    float *L,
    float *R,
    NSUInteger totalFrames,
    double startSec,
    double durSec,
    double freqStart,
    double freqEnd,
    double amp,
    double attackSec,
    double decayRate,
    double harmonic2,
    double pan // -1 left .. +1 right
) {
    NSUInteger startIdx = (NSUInteger)(startSec * kSampleRate);
    NSUInteger durFrames = (NSUInteger)(durSec * kSampleRate);
    if (startIdx >= totalFrames) return;
    NSUInteger endIdx = startIdx + durFrames;
    if (endIdx > totalFrames) endIdx = totalFrames;

    double gainL = sqrt(0.5 * (1.0 - pan));
    double gainR = sqrt(0.5 * (1.0 + pan));
    double phase = 0.0;
    double phase2 = 0.0;

    for (NSUInteger i = startIdx; i < endIdx; i++) {
        double t = (double)(i - startIdx) / kSampleRate;
        double u = durSec > 0.0 ? (t / durSec) : 1.0;
        double freq = freqStart + (freqEnd - freqStart) * u;
        phase += (2.0 * M_PI * freq) / kSampleRate;
        phase2 += (2.0 * M_PI * freq * 2.0) / kSampleRate;

        double attack = attackSec > 0.0 ? fmin(1.0, t / attackSec) : 1.0;
        // Smooth cosine fade-out on last 15% to guarantee zero click artifact
        double tail = u > 0.85 ? cos(((u - 0.85) / 0.15) * M_PI * 0.5) : 1.0;
        double env = attack * exp(-decayRate * t) * tail;

        double sample = (sin(phase) + harmonic2 * sin(phase2)) * amp * env;
        L[i] += (float)(sample * gainL);
        R[i] += (float)(sample * gainR);
    }
}

// Short crisp filtered impulse for realistic mechanical-glass mouse click texture
static void addClickTransient(
    float *L,
    float *R,
    NSUInteger totalFrames,
    double startSec,
    double amp
) {
    NSUInteger startIdx = (NSUInteger)(startSec * kSampleRate);
    NSUInteger durFrames = (NSUInteger)(0.014 * kSampleRate);
    if (startIdx >= totalFrames) return;
    NSUInteger endIdx = startIdx + durFrames;
    if (endIdx > totalFrames) endIdx = totalFrames;

    uint32_t rng = 0x5A17C0DEu;
    double prev = 0.0;
    for (NSUInteger i = startIdx; i < endIdx; i++) {
        double t = (double)(i - startIdx) / kSampleRate;
        rng = rng * 1664525u + 1013904223u;
        double white = ((double)(rng >> 8) / 16777216.0) * 2.0 - 1.0;
        // 1-pole high-pass for crisp tactile snap
        double hp = white - 0.72 * prev;
        prev = white;
        double env = exp(-420.0 * t);
        float s = (float)(hp * amp * env);
        L[i] += s;
        R[i] += s;
    }
}

static AVAudioPCMBuffer *buildBuffer(AVAudioFormat *fmt, double durationSec, void (^render)(float *L, float *R, NSUInteger n)) {
    AVAudioFrameCount frames = (AVAudioFrameCount)ceil(durationSec * kSampleRate);
    AVAudioPCMBuffer *buf = [[AVAudioPCMBuffer alloc] initWithPCMFormat:fmt frameCapacity:frames];
    if (!buf || !buf.floatChannelData) return nil;
    buf.frameLength = frames;

    float *L = buf.floatChannelData[0];
    float *R = buf.floatChannelData[1];
    memset(L, 0, frames * sizeof(float));
    memset(R, 0, frames * sizeof(float));

    render(L, R, frames);

    // Gentle soft-clipper limiter to ensure pristine output
    for (NSUInteger i = 0; i < frames; i++) {
        L[i] = clampF(tanhf(L[i]), -0.95f, 0.95f);
        R[i] = clampF(tanhf(R[i]), -0.95f, 0.95f);
    }
    return buf;
}

@interface HaloSfxEngine : NSObject
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) NSArray<AVAudioPlayerNode *> *players;
@property(nonatomic, strong) NSDictionary<NSString *, AVAudioPCMBuffer *> *buffers;
@property(nonatomic, assign) NSUInteger nextPlayerIdx;
@end

@implementation HaloSfxEngine

- (instancetype)init {
    self = [super init];
    if (self) {
        _engine = [[AVAudioEngine alloc] init];
        AVAudioFormat *fmt = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:kSampleRate channels:2];

        NSMutableArray<AVAudioPlayerNode *> *pool = [NSMutableArray arrayWithCapacity:PLAYER_POOL_SIZE];
        for (int i = 0; i < PLAYER_POOL_SIZE; i++) {
            AVAudioPlayerNode *node = [[AVAudioPlayerNode alloc] init];
            [_engine attachNode:node];
            [_engine connect:node to:_engine.mainMixerNode format:fmt];
            [pool addObject:node];
        }
        _players = pool;
        _nextPlayerIdx = 0;
        _buffers = [self synthesizeLibraryWithFormat:fmt];

        NSError *err = nil;
        [_engine prepare];
        [_engine startAndReturnError:&err];
    }
    return self;
}

- (NSDictionary<NSString *, AVAudioPCMBuffer *> *)synthesizeLibraryWithFormat:(AVAudioFormat *)fmt {
    NSMutableDictionary<NSString *, AVAudioPCMBuffer *> *lib = [NSMutableDictionary dictionary];

    // 1. click: Crisp tactile glass-mechanical tap for Halo's virtual cursor click
    lib[@"click"] = buildBuffer(fmt, 0.045, ^(float *L, float *R, NSUInteger n) {
        addClickTransient(L, R, n, 0.0, 0.24);
        addTone(L, R, n, 0.0, 0.032, 1380.0, 620.0, 0.16, 0.001, 140.0, 0.18, 0.0);
        addTone(L, R, n, 0.002, 0.036, 420.0, 240.0, 0.14, 0.001, 120.0, 0.08, 0.0);
    });

    // 2. confirm: Warm minimalist wooden-glass tick for toggles, selections, & confirmations
    lib[@"confirm"] = buildBuffer(fmt, 0.085, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0, 0.070, 740.0, 880.0, 0.18, 0.002, 52.0, 0.14, 0.0);
        addTone(L, R, n, 0.0, 0.040, 1480.0, 1480.0, 0.06, 0.001, 95.0, 0.0, 0.05);
    });

    // 3. back: Gentle downward subtle drop for navigating back or dismissing views
    lib[@"back"] = buildBuffer(fmt, 0.090, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0, 0.048, 660.0, 560.0, 0.14, 0.002, 65.0, 0.10, -0.05);
        addTone(L, R, n, 0.022, 0.062, 495.0, 440.0, 0.15, 0.002, 52.0, 0.08, -0.08);
    });

    // 4. send: Light, airy ascending fifth chime for sending prompts & launching tasks
    lib[@"send"] = buildBuffer(fmt, 0.140, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0, 0.085, 587.3, 620.0, 0.15, 0.003, 40.0, 0.12, -0.06);
        addTone(L, R, n, 0.036, 0.100, 880.0, 910.0, 0.17, 0.003, 32.0, 0.14, 0.08);
    });

    // 5. point: Clean glassy radar ping when virtual cursor flies to point at a UI element
    lib[@"point"] = buildBuffer(fmt, 0.160, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0, 0.140, 1046.5, 1046.5, 0.14, 0.003, 28.0, 0.16, 0.0);
        addTone(L, R, n, 0.028, 0.125, 1318.5, 1318.5, 0.11, 0.004, 30.0, 0.10, 0.08);
    });

    // 6. ptt_start: Soft rising warm pop confirming mic is live (Push-to-Talk pressed)
    lib[@"ptt_start"] = buildBuffer(fmt, 0.095, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0, 0.080, 440.0, 660.0, 0.18, 0.004, 42.0, 0.12, 0.0);
        addTone(L, R, n, 0.024, 0.065, 880.0, 940.0, 0.10, 0.003, 52.0, 0.06, 0.04);
    });

    // 7. ptt_stop: Soft falling double-tap confirming recording ended & transcribing started
    lib[@"ptt_stop"] = buildBuffer(fmt, 0.085, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0, 0.072, 620.0, 440.0, 0.16, 0.003, 48.0, 0.10, 0.0);
    });

    // 8. call_start: Welcoming warm 3-note ascending glass triad for starting Realtime Voice Call
    lib[@"call_start"] = buildBuffer(fmt, 0.240, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0,   0.130, 523.25, 523.25, 0.14, 0.004, 24.0, 0.12, -0.10);
        addTone(L, R, n, 0.045, 0.140, 659.25, 659.25, 0.15, 0.004, 22.0, 0.12,  0.00);
        addTone(L, R, n, 0.090, 0.145, 783.99, 783.99, 0.16, 0.004, 20.0, 0.14,  0.10);
    });

    // 9. call_end: Calm descending 2-note soft close for ending Realtime Voice Call
    lib[@"call_end"] = buildBuffer(fmt, 0.190, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0,   0.105, 659.25, 640.0,  0.14, 0.004, 28.0, 0.10,  0.06);
        addTone(L, R, n, 0.055, 0.130, 493.88, 466.16, 0.15, 0.004, 24.0, 0.08, -0.06);
    });

    // 10. done: Calm refined completion chime (major 6th) when task completes cleanly
    lib[@"done"] = buildBuffer(fmt, 0.220, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0,   0.130, 587.33, 587.33, 0.14, 0.004, 24.0, 0.12, -0.06);
        addTone(L, R, n, 0.055, 0.160, 987.77, 987.77, 0.15, 0.004, 20.0, 0.12,  0.08);
    });

    // 11. stop: Muted low gentle thud for stop / human takeover pause
    lib[@"stop"] = buildBuffer(fmt, 0.120, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0,   0.055, 360.0, 280.0, 0.17, 0.002, 58.0, 0.08, 0.0);
        addTone(L, R, n, 0.048, 0.065, 270.0, 220.0, 0.15, 0.002, 52.0, 0.06, 0.0);
    });

    // 12. error: Soft muted low-mid tone (never harsh/jarring)
    lib[@"error"] = buildBuffer(fmt, 0.150, ^(float *L, float *R, NSUInteger n) {
        addTone(L, R, n, 0.0,   0.070, 330.0, 311.1, 0.16, 0.003, 42.0, 0.14, -0.04);
        addTone(L, R, n, 0.058, 0.088, 277.2, 246.9, 0.16, 0.003, 36.0, 0.12,  0.04);
    });

    return lib;
}

- (void)playSoundNamed:(NSString *)name {
    AVAudioPCMBuffer *buf = _buffers[name];
    if (!buf) return;

    if (!_engine.isRunning) {
        NSError *err = nil;
        [_engine prepare];
        if (![_engine startAndReturnError:&err]) return;
    }

    AVAudioPlayerNode *node = _players[_nextPlayerIdx];
    _nextPlayerIdx = (_nextPlayerIdx + 1) % _players.count;

    [node stop];
    [node scheduleBuffer:buf atTime:nil options:AVAudioPlayerNodeBufferInterrupts completionHandler:nil];
    [node play];
}

@end

int main(int argc, const char *argv[]) {
    (void)argc;
    (void)argv;
    @autoreleasepool {
        HaloSfxEngine *sfx = [[HaloSfxEngine alloc] init];

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
            char buf[1024];
            while (fgets(buf, sizeof(buf), stdin) != NULL) {
                NSData *data = [NSData dataWithBytes:buf length:strlen(buf)];
                id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if (![obj isKindOfClass:[NSDictionary class]]) continue;
                NSDictionary *dict = (NSDictionary *)obj;
                NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";
                if ([cmd isEqualToString:@"quit"]) {
                    break;
                } else if ([cmd isEqualToString:@"play"]) {
                    NSString *sound = [dict[@"sound"] isKindOfClass:[NSString class]] ? dict[@"sound"] : @"";
                    if (sound.length > 0) {
                        dispatch_async(dispatch_get_main_queue(), ^{
                            [sfx playSoundNamed:sound];
                        });
                    }
                }
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                CFRunLoopStop(CFRunLoopGetMain());
            });
        });

        CFRunLoopRun();
        return 0;
    }
}
