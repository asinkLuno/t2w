//! Hy-MT2 prompt construction.
//!
//! The model has no system prompt and its GGUF carries no chat template, so the
//! official instruction and chat framing from the model card live here.

use std::fmt;

/// The target language, named by its full English name as the model card requires
/// (e.g. "Japanese", "Simplified Chinese").
#[derive(Debug)]
pub struct TargetLang(String);

#[derive(Debug)]
pub struct BlankLanguage;

impl fmt::Display for BlankLanguage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "target_lang must be a full language name, e.g. \"Japanese\""
        )
    }
}

impl TargetLang {
    /// # Errors
    ///
    /// [`BlankLanguage`] if the name is empty or whitespace.
    pub fn new(name: &str) -> Result<Self, BlankLanguage> {
        match name.trim() {
            "" => Err(BlankLanguage),
            name => Ok(Self(name.to_owned())),
        }
    }

    fn name(&self) -> &str {
        &self.0
    }
}

/// The "Default Translation" instruction from the model card.
pub fn instruction(target: &TargetLang, source: &str) -> String {
    format!(
        "Translate the following text into {}. Note that you should only output the translated \
         result without any additional explanation:\n\n{source}",
        target.name()
    )
}

const BOS: &str = "<｜hy_begin▁of▁sentence｜>";
const USER: &str = "<｜hy_User｜>";
const ASSISTANT: &str = "<｜hy_Assistant｜>";

/// The instruction framed as a single Hy chat turn, ending on the assistant tag.
pub fn chat_prompt(target: &TargetLang, source: &str) -> String {
    format!("{BOS}{USER}{}{ASSISTANT}", instruction(target, source))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instruction_follows_the_official_template() {
        let lang = TargetLang::new("Japanese").unwrap();
        assert_eq!(
            instruction(&lang, "Good morning."),
            "Translate the following text into Japanese. Note that you should only output \
             the translated result without any additional explanation:\n\nGood morning."
        );
    }

    #[test]
    fn language_name_must_not_be_blank() {
        assert!(TargetLang::new("Simplified Chinese").is_ok());
        assert!(TargetLang::new("").is_err());
        assert!(TargetLang::new("   ").is_err());
    }

    #[test]
    fn chat_prompt_wraps_the_instruction_in_hy_chat_tokens() {
        let lang = TargetLang::new("French").unwrap();
        assert_eq!(
            chat_prompt(&lang, "Hello."),
            "<｜hy_begin▁of▁sentence｜><｜hy_User｜>Translate the following text into French. \
             Note that you should only output the translated result without any additional \
             explanation:\n\nHello.<｜hy_Assistant｜>"
        );
    }
}
