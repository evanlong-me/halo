// Zero-dependency macOS AVFoundation + CoreAudio microphone helper for Halo.
//
// Key headphone-friendly behavior:
//   When the user wears Bluetooth/headset headphones (e.g. AirPods listening to music via A2DP),
//   opening the default headset mic forces macOS to downgrade audio playback into mono HFP/SCO.
//   Halo therefore inspects CoreAudio input devices and prioritizes the Mac's built-in microphone
//   (`kAudioDeviceTransportTypeBuiltIn`) via `kAudioOutputUnitProperty_CurrentDevice` on the
//   AVAudioEngine input AudioUnit — keeping headphone music playback crisp while capturing voice!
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
#import <stdio.h>
#import <stdlib.h>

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

static NSString *deviceNameForID(AudioDeviceID devId) {
    AudioObjectPropertyAddress addr = {
        kAudioDevicePropertyDeviceNameCFString,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    CFStringRef nameRef = NULL;
    UInt32 size = sizeof(nameRef);
    if (AudioObjectGetPropertyData(devId, &addr, 0, NULL, &size, &nameRef) == noErr && nameRef != NULL) {
        NSString *res = [(__bridge NSString *)nameRef copy];
        CFRelease(nameRef);
        return res;
    }
    return @"";
}

static AudioDeviceID getDefaultInputDeviceID(void) {
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyDefaultInputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    AudioDeviceID devId = kAudioObjectUnknown;
    UInt32 size = sizeof(devId);
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, &devId) != noErr) {
        return kAudioObjectUnknown;
    }
    return devId;
}

static BOOL isHeadsetOrBluetoothTransport(UInt32 transport) {
    return transport == kAudioDeviceTransportTypeBluetooth
        || transport == kAudioDeviceTransportTypeBluetoothLE
        || transport == kAudioDeviceTransportTypeAirPlay;
}

/// Finds the Mac's built-in microphone AudioDeviceID (e.g. "MacBook Pro Microphone").
static AudioDeviceID findBuiltInMacMicDeviceID(void) {
    AudioObjectPropertyAddress addr = {
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    UInt32 dataSize = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &addr, 0, NULL, &dataSize) != noErr || dataSize == 0) {
        return kAudioObjectUnknown;
    }
    UInt32 count = dataSize / sizeof(AudioDeviceID);
    AudioDeviceID *devices = (AudioDeviceID *)malloc(dataSize);
    if (!devices) return kAudioObjectUnknown;

    AudioDeviceID best = kAudioObjectUnknown;
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &dataSize, devices) == noErr) {
        for (UInt32 i = 0; i < count; i++) {
            AudioDeviceID dev = devices[i];
            if (!deviceHasInputChannels(dev)) continue;
            UInt32 transport = deviceTransportType(dev);
            if (transport == kAudioDeviceTransportTypeBuiltIn) {
                NSString *name = deviceNameForID(dev).lowercaseString;
                // Prefer actual MacBook / Mac built-in mic over external 3.5mm headset jack if multiple exist
                if ([name containsString:@"mac"] || [name containsString:@"built-in"] || [name containsString:@"内置"] || [name containsString:@"麦克风"]) {
                    best = dev;
                    break;
                }
                if (best == kAudioObjectUnknown) {
                    best = dev;
                }
            }
        }
    }
    free(devices);
    return best;
}

/// Binds the AVAudioEngine input AudioUnit to the Mac's built-in microphone whenever available
/// (preventing Bluetooth headphones from dropping out of high-quality A2DP music mode into HFP/SCO).
static void preferBuiltInMacMic(AVAudioInputNode *inputNode, BOOL alwaysPreferBuiltIn) {
    if (!inputNode) return;
    AudioDeviceID builtInId = findBuiltInMacMicDeviceID();
    if (builtInId == kAudioObjectUnknown) return;

    AudioDeviceID defaultId = getDefaultInputDeviceID();
    if (defaultId == builtInId) return;

    BOOL shouldSwitch = alwaysPreferBuiltIn;
    if (!shouldSwitch && defaultId != kAudioObjectUnknown) {
        UInt32 defTransport = deviceTransportType(defaultId);
        if (isHeadsetOrBluetoothTransport(defTransport)) {
            shouldSwitch = YES;
        }
    }
    if (!shouldSwitch) return;

    AudioUnit au = inputNode.audioUnit;
    if (!au) return;

    OSStatus st = AudioUnitSetProperty(
        au,
        kAudioOutputUnitProperty_CurrentDevice,
        kAudioUnitScope_Global,
        0,
        &builtInId,
        sizeof(builtInId)
    );
    if (st != noErr) {
        fprintf(stderr, "halo-mic: fallback to default input (set built-in mic err=%d)\n", (int)st);
    }
}

static int runStreamMode(double targetSampleRate) {
    AVAudioEngine *engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *inputNode = [engine inputNode];
    // Always prioritize the Mac's built-in microphone in Realtime mode so headphones stay on A2DP music output
    preferBuiltInMacMic(inputNode, YES);

    AVAudioFormat *hwFormat = [inputNode inputFormatForBus:0];
    if (!hwFormat || hwFormat.sampleRate <= 0 || hwFormat.channelCount == 0) {
        fprintf(stdout, "ERR:NO_INPUT_DEVICE\n");
        fflush(stdout);
        return 4;
    }

    AVAudioFormat *outFormat = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16
                                                                sampleRate:targetSampleRate
                                                                  channels:1
                                                               interleaved:YES];
    AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:hwFormat toFormat:outFormat];
    if (!converter) {
        fprintf(stdout, "ERR:CONVERTER_FAILED\n");
        fflush(stdout);
        return 5;
    }

    NSMutableData *pcmAccum = [NSMutableData data];
    // Flush ~100ms chunks: sampleRate * 2 bytes/sample * 0.1s
    NSUInteger chunkBytes = (NSUInteger)(targetSampleRate * 2.0 * 0.10);
    if (chunkBytes < 1600) chunkBytes = 1600;

    [inputNode installTapOnBus:0 bufferSize:2048 format:hwFormat block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
        (void)when;
        if (g_shouldStop) return;

        double ratio = targetSampleRate / hwFormat.sampleRate;
        AVAudioFrameCount outFrames = (AVAudioFrameCount)ceil((double)buffer.frameLength * ratio) + 64;
        AVAudioPCMBuffer *outBuf = [[AVAudioPCMBuffer alloc] initWithPCMFormat:outFormat frameCapacity:outFrames];
        if (!outBuf) return;

        __block BOOL fed = NO;
        NSError *convErr = nil;
        [converter convertToBuffer:outBuf error:&convErr withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount inNumberOfPackets, AVAudioConverterInputStatus *outStatus) {
            (void)inNumberOfPackets;
            if (fed) {
                *outStatus = AVAudioConverterInputStatus_NoDataNow;
                return nil;
            }
            fed = YES;
            *outStatus = AVAudioConverterInputStatus_HaveData;
            return buffer;
        }];

        if (convErr || outBuf.frameLength == 0 || !outBuf.int16ChannelData) return;

        int16_t *samples = outBuf.int16ChannelData[0];
        NSUInteger n = outBuf.frameLength;
        [pcmAccum appendBytes:samples length:(n * sizeof(int16_t))];

        if (pcmAccum.length >= chunkBytes) {
            // Compute RMS level over this chunk (0.0 .. 1.0)
            const int16_t *sPtr = (const int16_t *)pcmAccum.bytes;
            NSUInteger count = pcmAccum.length / sizeof(int16_t);
            double sumSq = 0.0;
            for (NSUInteger i = 0; i < count; i++) {
                double v = (double)sPtr[i] / 32768.0;
                sumSq += v * v;
            }
            double rms = count > 0 ? sqrt(sumSq / (double)count) : 0.0;
            double level = fmin(1.0, fmax(0.0, rms * 3.8));

            NSString *b64 = [pcmAccum base64EncodedStringWithOptions:0];
            fprintf(stdout, "LEVEL:%.3f\nPCM:%s\n", level, b64.UTF8String);
            fflush(stdout);
            [pcmAccum setLength:0];
        }
    }];

    NSError *startErr = nil;
    [engine prepare];
    if (![engine startAndReturnError:&startErr]) {
        fprintf(stdout, "ERR:ENGINE_START:%s\n", startErr.localizedDescription.UTF8String ?: "unknown");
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
    [inputNode removeTapOnBus:0];
    [engine stop];
    fprintf(stdout, "DONE\n");
    fflush(stdout);
    return 0;
}

static int runWavRecordMode(NSString *outPath) {
    AVAudioEngine *engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *inputNode = [engine inputNode];
    // Prefer built-in Mac mic when wearing Bluetooth/wireless headphones so music isn't interrupted
    preferBuiltInMacMic(inputNode, NO);

    AVAudioFormat *hwFormat = [inputNode inputFormatForBus:0];
    if (!hwFormat || hwFormat.sampleRate <= 0 || hwFormat.channelCount == 0) {
        fprintf(stdout, "ERR:NO_INPUT_DEVICE\n");
        fflush(stdout);
        return 4;
    }

    AVAudioFormat *outFormat = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16
                                                                sampleRate:16000.0
                                                                  channels:1
                                                               interleaved:YES];
    AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:hwFormat toFormat:outFormat];
    if (!converter) {
        fprintf(stdout, "ERR:CONVERTER_FAILED\n");
        fflush(stdout);
        return 5;
    }

    NSURL *url = [NSURL fileURLWithPath:outPath];
    NSDictionary *fileSettings = @{
        AVFormatIDKey: @(kAudioFormatLinearPCM),
        AVSampleRateKey: @(16000.0),
        AVNumberOfChannelsKey: @(1),
        AVLinearPCMBitDepthKey: @(16),
        AVLinearPCMIsFloatKey: @NO,
        AVLinearPCMIsBigEndianKey: @NO,
    };

    NSError *fileErr = nil;
    AVAudioFile *audioFile = [[AVAudioFile alloc] initForWriting:url
                                                        settings:fileSettings
                                                    commonFormat:AVAudioPCMFormatInt16
                                                     interleaved:YES
                                                           error:&fileErr];
    if (!audioFile || fileErr) {
        fprintf(stdout, "ERR:INIT_FAILED:%s\n", fileErr.localizedDescription.UTF8String ?: "unknown");
        fflush(stdout);
        return 4;
    }

    dispatch_queue_t writeQueue = dispatch_queue_create("me.evanlong.halo.micwrite", DISPATCH_QUEUE_SERIAL);

    [inputNode installTapOnBus:0 bufferSize:1024 format:hwFormat block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
        (void)when;
        if (g_shouldStop) return;

        double ratio = 16000.0 / hwFormat.sampleRate;
        AVAudioFrameCount outFrames = (AVAudioFrameCount)ceil((double)buffer.frameLength * ratio) + 64;
        AVAudioPCMBuffer *outBuf = [[AVAudioPCMBuffer alloc] initWithPCMFormat:outFormat frameCapacity:outFrames];
        if (!outBuf) return;

        __block BOOL fed = NO;
        NSError *convErr = nil;
        [converter convertToBuffer:outBuf error:&convErr withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount inNumberOfPackets, AVAudioConverterInputStatus *outStatus) {
            (void)inNumberOfPackets;
            if (fed) {
                *outStatus = AVAudioConverterInputStatus_NoDataNow;
                return nil;
            }
            fed = YES;
            *outStatus = AVAudioConverterInputStatus_HaveData;
            return buffer;
        }];

        if (convErr || outBuf.frameLength == 0 || !outBuf.int16ChannelData) return;

        const int16_t *sPtr = outBuf.int16ChannelData[0];
        NSUInteger count = outBuf.frameLength;
        double sumSq = 0.0;
        for (NSUInteger i = 0; i < count; i++) {
            double v = (double)sPtr[i] / 32768.0;
            sumSq += v * v;
        }
        double rms = count > 0 ? sqrt(sumSq / (double)count) : 0.0;
        double level = fmin(1.0, fmax(0.0, rms * 3.8));
        fprintf(stdout, "LEVEL:%.3f\n", level);
        fflush(stdout);

        dispatch_sync(writeQueue, ^{
            if (!g_shouldStop) {
                NSError *wErr = nil;
                [audioFile writeFromBuffer:outBuf error:&wErr];
            }
        });
    }];

    NSError *startErr = nil;
    [engine prepare];
    if (![engine startAndReturnError:&startErr]) {
        fprintf(stdout, "ERR:ENGINE_START:%s\n", startErr.localizedDescription.UTF8String ?: "unknown");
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
    [inputNode removeTapOnBus:0];
    [engine stop];
    dispatch_sync(writeQueue, ^{});
    audioFile = nil;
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
