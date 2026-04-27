// Token monitor — tracks context window usage and signals when the
// T3 span trigger threshold is reached (default 70%).
//
// Used by the InductionScheduler to close a span when the conversation
// is pressing against the context window limit, replacing the old
// compression approach with a clean span boundary instead.

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/// Configuration for the token monitor.
#[derive(Debug, Clone)]
pub struct TokenMonitorConfig {
    /// Trigger T3 when context reaches this fraction of max_tokens. Default: 0.70.
    pub threshold: f64,
    /// Maximum token limit for the context window.
    pub max_context_tokens: u64,
}

impl Default for TokenMonitorConfig {
    fn default() -> Self {
        Self {
            threshold: 0.70,
            max_context_tokens: 128_000,
        }
    }
}

// ---------------------------------------------------------------------------
// Monitor
// ---------------------------------------------------------------------------

/// Monitors token usage and signals when the T3 span trigger fires.
#[derive(Debug)]
pub struct TokenMonitor {
    config: TokenMonitorConfig,
    current_tokens: u64,
}

impl TokenMonitor {
    pub fn new(config: TokenMonitorConfig) -> Self {
        Self {
            config,
            current_tokens: 0,
        }
    }

    /// Update the current token count.
    pub fn update(&mut self, tokens: u64) {
        self.current_tokens = tokens;
    }

    /// Add tokens to the current count.
    pub fn add(&mut self, tokens: u64) {
        self.current_tokens += tokens;
    }

    /// Returns true when the context has reached the T3 threshold.
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss
    )]
    pub fn should_close_span(&self) -> bool {
        let threshold_tokens =
            (self.config.max_context_tokens as f64 * self.config.threshold) as u64;
        self.current_tokens >= threshold_tokens
    }

    /// Current token count.
    pub fn current_tokens(&self) -> u64 {
        self.current_tokens
    }

    /// Context usage as a fraction (0.0 to 1.0+).
    #[allow(clippy::cast_precision_loss)]
    pub fn usage_fraction(&self) -> f64 {
        self.current_tokens as f64 / self.config.max_context_tokens as f64
    }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/// Simple token estimation (chars / 4 as a rough approximation).
pub fn estimate_tokens(text: &str) -> u64 {
    (text.len() as u64).div_ceil(4)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn below_threshold_no_close() {
        let mut monitor = TokenMonitor::new(TokenMonitorConfig {
            threshold: 0.7,
            max_context_tokens: 100_000,
        });
        monitor.update(50_000);
        assert!(!monitor.should_close_span());
    }

    #[test]
    fn at_threshold_closes() {
        let mut monitor = TokenMonitor::new(TokenMonitorConfig {
            threshold: 0.7,
            max_context_tokens: 100_000,
        });
        monitor.update(70_000);
        assert!(monitor.should_close_span());
    }

    #[test]
    fn add_accumulates() {
        let mut monitor = TokenMonitor::new(TokenMonitorConfig::default());
        monitor.add(10_000);
        monitor.add(10_000);
        assert_eq!(monitor.current_tokens(), 20_000);
    }

    #[test]
    fn usage_fraction_correct() {
        let mut monitor = TokenMonitor::new(TokenMonitorConfig {
            max_context_tokens: 100_000,
            ..Default::default()
        });
        monitor.update(50_000);
        assert!((monitor.usage_fraction() - 0.5).abs() < 0.01);
    }

    #[test]
    fn estimate_tokens_rough() {
        let tokens = estimate_tokens("Hello world this is a test");
        assert!(tokens > 0);
        assert!(tokens < 20);
    }
}
