mod download_chunked;
mod paths;
mod runtime_mlx;
mod runtime_probe;
mod specs;
mod asr;
mod download;
mod tts;
mod types;

pub use types::{discover_installed_voices, get_status, is_model_ready, is_tts_in_flight, prewarm_asr_async, prewarm_sensevoice_async, prewarm_tts_async, prewarm_voice_engines_async, TranscribeResult, VoiceModelArgs, VoiceModelState, VoicePresetOption, VoiceSpeakArgs, VoiceStatusResult};
pub use download::{cancel_download, parse_content_range_total, start_download};
pub use asr::{clean_text_for_speech, delete_model, transcribe_pcm_base64, trim_pcm16_silence};
pub use tts::{cancel_tts_synthesis_nonblocking, speak, stop_speaking, stream_audio_play_with_gen, stream_audio_stop, tts_stream_enqueue};

#[cfg(test)]
mod tests;
