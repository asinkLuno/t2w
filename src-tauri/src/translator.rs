//! Hy-MT2 inference through llama.cpp.

use std::{num::NonZeroU32, path::Path};

use llama_cpp_2::{
    LlamaCppError,
    context::params::LlamaContextParams,
    llama_backend::LlamaBackend,
    model::{LlamaModel, params::LlamaModelParams},
    sampling::LlamaSampler,
};

use crate::prompt::{self, TargetLang};

/// One translation is a few hundred tokens at most; a small window keeps the KV cache phone-friendly.
const N_CTX: u32 = 2048;
/// Cap on generated tokens, leaving room for the prompt inside `N_CTX`.
const MAX_NEW_TOKENS: usize = 1024;
/// Sampling settings recommended on the Hy-MT2 model card.
const TOP_K: i32 = 20;
const TOP_P: f32 = 0.6;
const TEMPERATURE: f32 = 0.7;
const REPEAT_PENALTY: f32 = 1.05;

/// A loaded Hy-MT2 model that can translate text.
pub struct Translator {
    backend: LlamaBackend,
    model: LlamaModel,
}

#[derive(Debug, thiserror::Error)]
pub enum TranslateError {
    #[error(transparent)]
    Llama(#[from] LlamaCppError),
    #[error("the model produced no translation within {MAX_NEW_TOKENS} tokens")]
    Unfinished,
}

impl Translator {
    /// # Errors
    ///
    /// [`LlamaCppError`] if llama.cpp cannot initialise or `path` is not a loadable GGUF.
    pub fn load(path: &Path) -> Result<Self, LlamaCppError> {
        let backend = LlamaBackend::init()?;
        let model = LlamaModel::load_from_file(&backend, path, &LlamaModelParams::default())?;
        Ok(Self { backend, model })
    }

    /// Translates `source` into `target`.
    ///
    /// Every call runs in a fresh context so translations never share a KV cache.
    ///
    /// # Errors
    ///
    /// [`LlamaCppError`] for llama.cpp failures (including a prompt longer than `N_CTX`),
    /// [`TranslateError::Unfinished`] if generation hits `MAX_NEW_TOKENS` without stopping.
    pub fn translate(
        &self,
        target: &TargetLang,
        source: &str,
        on_piece: impl FnMut(&str),
    ) -> Result<(), TranslateError> {
        let params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(N_CTX));
        let mut ctx = self
            .model
            .new_context(&self.backend, params)
            .map_err(LlamaCppError::from)?;
        let prompt = self.model.vocab().tokenize(
            prompt::chat_prompt(target, source).as_bytes(),
            false,
            true,
        );
        generate(&self.model, &mut ctx, &prompt, on_piece)
    }
}

fn generate(
    model: &LlamaModel,
    ctx: &mut llama_cpp_2::context::LlamaContext<'_>,
    prompt: &[llama_cpp_2::token::LlamaToken],
    mut on_piece: impl FnMut(&str),
) -> Result<(), TranslateError> {
    let vocab = model.vocab();
    let mut sampler = LlamaSampler::chain_simple([
        LlamaSampler::penalties(model.n_vocab(), N_CTX as i32, REPEAT_PENALTY, 0.0, 0.0),
        LlamaSampler::top_k(TOP_K),
        LlamaSampler::top_p(TOP_P, 1),
        LlamaSampler::temp(TEMPERATURE),
        LlamaSampler::dist(0),
    ]);

    let mut batch = llama_cpp_2::llama_batch::LlamaBatch::new(prompt.len() + 1, 1);
    for (pos, token) in prompt.iter().enumerate() {
        batch
            .add(*token, pos as i32, &[0], pos == prompt.len() - 1)
            .map_err(LlamaCppError::from)?;
    }
    ctx.decode(&mut batch).map_err(LlamaCppError::from)?;

    let mut output: Vec<u8> = Vec::new();
    let mut sent = 0usize;
    for step in 0..MAX_NEW_TOKENS {
        let token = sample(ctx, &mut sampler);
        if vocab.is_eog(token) {
            if output.len() > sent {
                on_piece(&String::from_utf8_lossy(&output[sent..]));
            }
            return Ok(());
        }
        output.extend(vocab.token_to_piece(token, false, None));
        batch.clear();
        // 只发已完成 UTF-8 的前缀：多字节字符拆在两个 token 里时，等补齐再发。
        let complete = match std::str::from_utf8(&output) {
            Ok(_) => output.len(),
            Err(e) => e.valid_up_to(),
        };
        if complete > sent {
            let piece = std::str::from_utf8(&output[sent..complete]).unwrap();
            on_piece(if sent == 0 { piece.trim_start() } else { piece });
            sent = complete;
        }
        batch
            .add(token, (prompt.len() + step) as i32, &[0], true)
            .map_err(LlamaCppError::from)?;
        ctx.decode(&mut batch).map_err(LlamaCppError::from)?;
    }
    Err(TranslateError::Unfinished)
}

fn sample(
    ctx: &llama_cpp_2::context::LlamaContext<'_>,
    sampler: &mut LlamaSampler,
) -> llama_cpp_2::token::LlamaToken {
    let mut candidates = ctx.token_data_array();
    candidates.apply_sampler(sampler);
    candidates
        .selected_token()
        .expect("sampler always selects a token")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs a Hy-MT2 GGUF at `T2W_MODEL`; run with `cargo test --lib translator -- --ignored`.
    #[test]
    #[ignore]
    fn translates_english_into_chinese() {
        let path = std::env::var("T2W_MODEL").expect("set T2W_MODEL to the GGUF path");
        let translator = Translator::load(Path::new(&path)).unwrap();
        let started = std::time::Instant::now();
        let mut output = String::new();
        translator
            .translate(
                &TargetLang::new("Simplified Chinese").unwrap(),
                "The weather is nice today.",
                |piece| output.push_str(piece),
            )
            .unwrap();
        eprintln!("translated in {:?}: {output}", started.elapsed());
        assert!(
            output.contains("天气"),
            "expected a translation, got {output:?}"
        );
    }
}
