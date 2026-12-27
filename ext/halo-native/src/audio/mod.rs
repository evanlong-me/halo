mod dsp_aec;
mod playback_engine;
pub mod ca;
pub mod auth;
pub mod devices;
pub mod dsp;
pub mod mic_capture;
pub mod playback;
pub mod sfx;

pub use auth::{check_microphone_auth, request_microphone_auth};
pub use mic_capture::{stream_mic_poll, stream_mic_set_barge_in_enabled, stream_mic_set_muted, stream_mic_start, stream_mic_stop, StreamMicPollResult};
pub use playback::{current_playback_echo_rms, stream_audio_barged_turn_gen, stream_audio_buffered_ms, stream_audio_is_active, stream_audio_play_base64_with_gen, stream_audio_play_pcm_with_gen, stream_audio_soft_barge_in, stream_audio_stop};
pub use sfx::sfx_play;
