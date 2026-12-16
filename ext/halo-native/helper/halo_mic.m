// Zero-dependency macOS CoreAudio AudioQueue microphone helper for Halo.
//
// Ultra-fast & headphone-friendly behavior:
//   Using CoreAudio `AudioQueueNewInput` bound directly to the Mac's built-in microphone
//   (`kAudioQueueProperty_CurrentDevice` -> `BuiltInMicrophoneDevice`) avoids initializing
//   `AVAudioEngine`'s default input graph (which wakes Bluetooth/HFP headsets for ~2 seconds
//   and downgrades headphone music from A2DP to mono SCO).
//   Startup latency drops from ~2,500ms to ~350ms while keeping AirPods/headphone playback crisp!
//
// Supports TWO modes:
//   1) File WAV mode (for local Qwen3-ASR):
//        halo-mic <output.wav>
//      Prints "READY\n", streams live "LEVEL:<0.000-1.000>\n" every ~50ms, stops on stdin "stop\n" / EOF.
//   2) Live PCM16 streaming mode (for Full-Duplex Realtime APIs):
//        halo-mic --stream [--rate 16000|24000]
//      Prints "READY\n", streams "PCM:<base64>\n" (~100ms mono PCM16 LE chunks) and "LEVEL:<0.000-1.000>\n".

#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#import <math.h>
#import <signal.h>
#import <stdint.h>
#import <stdio.h>
#import <stdlib.h>
#import <string.h>

static volatile sig_atomic_t g_shouldStop = 0;

static void handle_signal(int sig) {
    (void)sig;
    g_shouldStop = 1;
}

static BOOL ensureMicPermission(void) {
    AVAuthorizationStatus auth = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (auth == AVAuthorizationStatusNotDetermined) {
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block BOOL granted = NO;
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL ok) {
            granted = ok;
            dispatch_semaphore_signal(sem);
        }];
        dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(60 * NSEC_PER_SEC)));
        return granted;
    }
    return auth == AVAuthorizationStatusAuthorized;
}

static BOOL deviceHasInputChannels(AudioDeviceID devId) {
    AudioObjectPropertyAddress addr = {
        kAudioDevicePropertyStreamConfiguration,
        kAudioDevicePropertyScopeInput,
        kAudioObjectPropertyElementMain
    };
    UInt32 dataSize = 0;
    if (AudioObjectGetPropertyDataSize(devId, &addr, 0, NULL, &dataSize) != noErr || dataSize == 0) {
        return NO;
    }
    AudioBufferList *bufList = (AudioBufferList *)malloc(dataSize);
    if (!bufList) return NO;
    BOOL hasInput = NO;
    if (AudioObjectGetPropertyData(devId, &addr, 0, NULL, &dataSize, bufList) == noErr) {
        for (UInt32 i = 0; i < bufList->mNumberBuffers; i++) {
            if (bufList->mBuffers[i].mNumberChannels > 0) {
                hasInput = YES;
                break;
            }
        }
    }
    free(bufList);
    return hasInput;
}

static UInt32 deviceTransportType(AudioDeviceID devId) {
    AudioObjectPropertyAddress addr = {
        kAudioDevicePropertyTransportType,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    UInt32 transport = 0;
    UInt32 size = sizeof(transport);
    if (AudioObjectGetPropertyData(devId, &addr, 0, NULL, &size, &transport) != noErr) {
        return 0;
    }
    return transport;
}

static NSString *deviceStringProperty(AudioDeviceID devId, AudioObjectPropertySelector sel) {
    AudioObjectPropertyAddress addr = {
        sel,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    CFStringRef strRef = NULL;
    UInt32 size = sizeof(strRef);
    if (AudioObjectGetPropertyData(devId, &addr, 0, NULL, &size, &strRef) == noErr && strRef != NULL) {
        NSString *res = [(__bridge NSString *)strRef copy];
        CFRelease(strRef);
        return res;
    }
    return @"";
}

static NSString *findBuiltInMacMicUID(void) {
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    UInt32 dataSize = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &addr, 0, NULL, &dataSize) != noErr || dataSize == 0) {
        return nil;
    }
    UInt32 count = dataSize / sizeof(AudioDeviceID);
    AudioDeviceID *devices = (AudioDeviceID *)malloc(dataSize);
    if (!devices) return nil;

    AudioDeviceID best = kAudioObjectUnknown;
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &dataSize, devices) == noErr) {
        for (UInt32 i = 0; i < count; i++) {
            AudioDeviceID dev = devices[i];
            if (deviceTransportType(dev) != kAudioDeviceTransportTypeBuiltIn) continue;
            if (!deviceHasInputChannels(dev)) continue;
            NSString *name = deviceStringProperty(dev, kAudioDevicePropertyDeviceNameCFString).lowercaseString;
            if ([name containsString:@"mac"] || [name containsString:@"built-in"] || [name containsString:@"内置"] || [name containsString:@"麦克风"]) {
                best = dev;
                break;
            }
            if (best == kAudioObjectUnknown) {
                best = dev;
            }
        }
    }
    free(devices);
    if (best == kAudioObjectUnknown) return nil;
    NSString *uid = deviceStringProperty(best, kAudioDevicePropertyDeviceUID);
    return uid.length > 0 ? uid : nil;
}

/// Binds an AudioQueue directly to the Mac's built-in microphone before AudioQueueStart,
/// avoiding any CoreAudio wake-up of Bluetooth headsets or Continuity Camera microphones.
static void bindAudioQueueToBuiltInMic(AudioQueueRef aq) {
    if (!aq) return;
    // Fast path: standard Apple Silicon / Intel MacBook built-in mic UID (zero device-enumeration cost)
    CFStringRef fastUid = CFSTR("BuiltInMicrophoneDevice");
    if (AudioQueueSetProperty(aq, kAudioQueueProperty_CurrentDevice, &fastUid, sizeof(fastUid)) == noErr) {
        return;
    }
    // Fallback: scan CoreAudio devices for any BuiltIn input UID
    NSString *uid = findBuiltInMacMicUID();
    if (uid.length > 0) {
        CFStringRef uidRef = (__bridge CFStringRef)uid;
        (void)AudioQueueSetProperty(aq, kAudioQueueProperty_CurrentDevice, &uidRef, sizeof(uidRef));
    }
}

static double computeRmsLevel(const int16_t *samples, size_t count) {
    if (!samples || count == 0) return 0.0;
    double sumSq = 0.0;
    for (size_t i = 0; i < count; i++) {
        double v = (double)samples[i] / 32768.0;
        sumSq += v * v;
    }
    double rms = sqrt(sumSq / (double)count);
    return fmin(1.0, fmax(0.0, rms * 3.8));
}

// MARK: - Live PCM16 Streaming Mode

static void streamAudioQueueCallback(
    void *inUserData,
    AudioQueueRef inAQ,
    AudioQueueBufferRef inBuffer,
    const AudioTimeStamp *inStartTime,
    UInt32 inNumPackets,
    const AudioStreamPacketDescription *inPacketDesc
) {
    (void)inUserData;
    (void)inStartTime;
    (void)inNumPackets;
    (void)inPacketDesc;

    if (!g_shouldStop && inBuffer->mAudioDataByteSize > 0) {
        @autoreleasepool {
            const int16_t *samples = (const int16_t *)inBuffer->mAudioData;
            size_t count = (size_t)(inBuffer->mAudioDataByteSize / sizeof(int16_t));
            double level = computeRmsLevel(samples, count);

            NSData *pcmData = [NSData dataWithBytesNoCopy:inBuffer->mAudioData
                                                   length:inBuffer->mAudioDataByteSize
                                             freeWhenDone:NO];
            NSString *b64 = [pcmData base64EncodedStringWithOptions:0];
            fprintf(stdout, "LEVEL:%.3f\nPCM:%s\n", level, b64.UTF8String);
            fflush(stdout);
        }
    }

    if (!g_shouldStop) {
        AudioQueueEnqueueBuffer(inAQ, inBuffer, 0, NULL);
    }
}

static int runStreamMode(double targetSampleRate) {
    AudioStreamBasicDescription fmt = {0};
    fmt.mSampleRate = targetSampleRate;
    fmt.mFormatID = kAudioFormatLinearPCM;
    fmt.mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked;
    fmt.mFramesPerPacket = 1;
    fmt.mChannelsPerFrame = 1;
    fmt.mBitsPerChannel = 16;
    fmt.mBytesPerPacket = 2;
    fmt.mBytesPerFrame = 2;

    AudioQueueRef aq = NULL;
    OSStatus st = AudioQueueNewInput(&fmt, streamAudioQueueCallback, NULL, NULL, NULL, 0, &aq);
    if (st != noErr || !aq) {
        fprintf(stdout, "ERR:QUEUE_CREATE:%d\n", (int)st);
        fflush(stdout);
        return 4;
    }

    bindAudioQueueToBuiltInMic(aq);

    // ~100ms mono PCM16 chunk per buffer
    UInt32 bufBytes = (UInt32)(targetSampleRate * 2.0 * 0.10);
    if (bufBytes < 1600) bufBytes = 1600;
    bufBytes = (bufBytes + 1) & ~1u;

    for (int i = 0; i < 4; i++) {
        AudioQueueBufferRef buf = NULL;
        if (AudioQueueAllocateBuffer(aq, bufBytes, &buf) != noErr || !buf) {
            AudioQueueDispose(aq, true);
            fprintf(stdout, "ERR:QUEUE_ALLOC\n");
            fflush(stdout);
            return 5;
        }
        AudioQueueEnqueueBuffer(aq, buf, 0, NULL);
    }

    st = AudioQueueStart(aq, NULL);
    if (st != noErr) {
        AudioQueueDispose(aq, true);
        fprintf(stdout, "ERR:ENGINE_START:%d\n", (int)st);
        fflush(stdout);
        return 6;
    }

    fprintf(stdout, "READY\n");
    fflush(stdout);

    char buf[128];
    while (!g_shouldStop && fgets(buf, sizeof(buf), stdin) != NULL) {
        if (strncmp(buf, "stop", 4) == 0) {
            break;
        }
    }

    g_shouldStop = 1;
    AudioQueueStop(aq, true);
    AudioQueueDispose(aq, true);
    fprintf(stdout, "DONE\n");
    fflush(stdout);
    return 0;
}

// MARK: - Local 16kHz Mono WAV Recording Mode (Push-to-Talk)

typedef struct {
    FILE *fp;
    uint32_t dataBytes;
} WavRecordContext;

static void writeLe16(uint8_t *dst, uint16_t v) {
    dst[0] = (uint8_t)(v & 0xFF);
    dst[1] = (uint8_t)((v >> 8) & 0xFF);
}

static void writeLe32(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFF);
    dst[1] = (uint8_t)((v >> 8) & 0xFF);
    dst[2] = (uint8_t)((v >> 16) & 0xFF);
    dst[3] = (uint8_t)((v >> 24) & 0xFF);
}

static void writeWavHeader(FILE *fp, uint32_t sampleRate, uint32_t dataBytes) {
    uint8_t hdr[44];
    memcpy(hdr + 0, "RIFF", 4);
    writeLe32(hdr + 4, 36 + dataBytes);
    memcpy(hdr + 8, "WAVE", 4);
    memcpy(hdr + 12, "fmt ", 4);
    writeLe32(hdr + 16, 16);
    writeLe16(hdr + 20, 1); // PCM
    writeLe16(hdr + 22, 1); // Mono
    writeLe32(hdr + 24, sampleRate);
    writeLe32(hdr + 28, sampleRate * 2);
    writeLe16(hdr + 32, 2);
    writeLe16(hdr + 34, 16);
    memcpy(hdr + 36, "data", 4);
    writeLe32(hdr + 40, dataBytes);
    fseek(fp, 0, SEEK_SET);
    fwrite(hdr, 1, sizeof(hdr), fp);
}

static void wavAudioQueueCallback(
    void *inUserData,
    AudioQueueRef inAQ,
    AudioQueueBufferRef inBuffer,
    const AudioTimeStamp *inStartTime,
    UInt32 inNumPackets,
    const AudioStreamPacketDescription *inPacketDesc
) {
    (void)inStartTime;
    (void)inNumPackets;
    (void)inPacketDesc;
    WavRecordContext *ctx = (WavRecordContext *)inUserData;

    if (!g_shouldStop && ctx && ctx->fp && inBuffer->mAudioDataByteSize > 0) {
        size_t written = fwrite(inBuffer->mAudioData, 1, inBuffer->mAudioDataByteSize, ctx->fp);
        ctx->dataBytes += (uint32_t)written;

        const int16_t *samples = (const int16_t *)inBuffer->mAudioData;
        size_t count = (size_t)(inBuffer->mAudioDataByteSize / sizeof(int16_t));
        double level = computeRmsLevel(samples, count);
        fprintf(stdout, "LEVEL:%.3f\n", level);
        fflush(stdout);
    }

    if (!g_shouldStop) {
        AudioQueueEnqueueBuffer(inAQ, inBuffer, 0, NULL);
    }
}

static int runWavRecordMode(NSString *outPath) {
    FILE *fp = fopen(outPath.fileSystemRepresentation, "wb");
    if (!fp) {
        fprintf(stdout, "ERR:INIT_FAILED:fopen\n");
        fflush(stdout);
        return 4;
    }
    writeWavHeader(fp, 16000, 0);

    WavRecordContext ctx = { fp, 0 };

    AudioStreamBasicDescription fmt = {0};
    fmt.mSampleRate = 16000.0;
    fmt.mFormatID = kAudioFormatLinearPCM;
    fmt.mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked;
    fmt.mFramesPerPacket = 1;
    fmt.mChannelsPerFrame = 1;
    fmt.mBitsPerChannel = 16;
    fmt.mBytesPerPacket = 2;
    fmt.mBytesPerFrame = 2;

    AudioQueueRef aq = NULL;
    OSStatus st = AudioQueueNewInput(&fmt, wavAudioQueueCallback, &ctx, NULL, NULL, 0, &aq);
    if (st != noErr || !aq) {
        fclose(fp);
        fprintf(stdout, "ERR:QUEUE_CREATE:%d\n", (int)st);
        fflush(stdout);
        return 5;
    }

    bindAudioQueueToBuiltInMic(aq);

    // ~50ms chunks at 16kHz mono PCM16 = 1600 bytes (responsive waveform metering)
    const UInt32 bufBytes = 1600;
    for (int i = 0; i < 4; i++) {
        AudioQueueBufferRef buf = NULL;
        if (AudioQueueAllocateBuffer(aq, bufBytes, &buf) != noErr || !buf) {
            AudioQueueDispose(aq, true);
            fclose(fp);
            fprintf(stdout, "ERR:QUEUE_ALLOC\n");
            fflush(stdout);
            return 5;
        }
        AudioQueueEnqueueBuffer(aq, buf, 0, NULL);
    }

    st = AudioQueueStart(aq, NULL);
    if (st != noErr) {
        AudioQueueDispose(aq, true);
        fclose(fp);
        fprintf(stdout, "ERR:ENGINE_START:%d\n", (int)st);
        fflush(stdout);
        return 6;
    }

    fprintf(stdout, "READY\n");
    fflush(stdout);

    char buf[128];
    while (!g_shouldStop && fgets(buf, sizeof(buf), stdin) != NULL) {
        if (strncmp(buf, "stop", 4) == 0) {
            break;
        }
    }

    g_shouldStop = 1;
    AudioQueueStop(aq, true);
    AudioQueueDispose(aq, true);

    writeWavHeader(fp, 16000, ctx.dataBytes);
    fflush(fp);
    fclose(fp);

    fprintf(stdout, "DONE\n");
    fflush(stdout);
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 2) {
            fprintf(stderr, "ERR:MISSING_OUTPUT_PATH\n");
            return 2;
        }

        signal(SIGTERM, handle_signal);
        signal(SIGINT, handle_signal);

        if (strcmp(argv[1], "--check-auth") == 0) {
            AVAuthorizationStatus st = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
            if (st == AVAuthorizationStatusAuthorized) {
                fprintf(stdout, "granted\n");
            } else if (st == AVAuthorizationStatusDenied || st == AVAuthorizationStatusRestricted) {
                fprintf(stdout, "denied\n");
            } else {
                fprintf(stdout, "not_determined\n");
            }
            fflush(stdout);
            return 0;
        }

        if (strcmp(argv[1], "--request-auth") == 0) {
            BOOL ok = ensureMicPermission();
            fprintf(stdout, "%s\n", ok ? "granted" : "denied");
            fflush(stdout);
            return 0;
        }

        if (!ensureMicPermission()) {
            fprintf(stdout, "ERR:MIC_DENIED\n");
            fflush(stdout);
            return 3;
        }

        if (strcmp(argv[1], "--stream") == 0) {
            double rate = 16000.0;
            for (int i = 2; i < argc; i++) {
                if (strcmp(argv[i], "--rate") == 0 && i + 1 < argc) {
                    rate = atof(argv[++i]);
                    if (rate < 8000.0) rate = 16000.0;
                    if (rate > 48000.0) rate = 24000.0;
                }
            }
            return runStreamMode(rate);
        }

        NSString *outPath = [NSString stringWithUTF8String:argv[1]];
        return runWavRecordMode(outPath);
    }
}
