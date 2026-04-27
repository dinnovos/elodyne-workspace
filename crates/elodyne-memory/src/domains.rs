// Domain classification for memory facts.
//
// Each fact is classified by domain for organization and retrieval.
// Default domains are always available; custom domains from YAML config
// are merged without duplication.

/// Default domains always available, even without YAML configuration.
pub const DEFAULT_DOMAINS: &[&str] = &[
    "personal", "trabajo", "estudio", "salud", "finanzas", "general",
];

/// Build the full list of available domains by merging defaults with
/// custom domains from the persona YAML config.
///
/// Duplicates between defaults and custom are removed (defaults take
/// precedence in ordering). The result is a deduplicated `Vec<String>`.
///
/// Uses linear search — domain lists are small by design (< 50 items).
pub fn available_domains(custom: &[String]) -> Vec<String> {
    let mut domains: Vec<String> = DEFAULT_DOMAINS.iter().map(|s| (*s).into()).collect();

    for d in custom {
        let normalized = d.trim().to_lowercase();
        if !normalized.is_empty() && !domains.contains(&normalized) {
            domains.push(normalized);
        }
    }

    domains
}

/// Validate a domain string against the available domains list.
///
/// Returns the domain as-is if it exists in `available`, otherwise
/// falls back to `"general"`.
pub fn validate_domain(domain: &str, available: &[String]) -> String {
    let normalized = domain.trim().to_lowercase();
    if available.contains(&normalized) {
        normalized
    } else {
        "general".into()
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_config_returns_six_defaults() {
        let domains = available_domains(&[]);
        assert_eq!(domains.len(), 6);
        for expected in DEFAULT_DOMAINS {
            assert!(
                domains.contains(&(*expected).to_string()),
                "missing default domain: {expected}"
            );
        }
    }

    #[test]
    fn custom_domains_added_to_defaults() {
        let custom = vec!["crypto".into(), "gaming".into()];
        let domains = available_domains(&custom);
        assert_eq!(domains.len(), 8);
        assert!(domains.contains(&"crypto".into()));
        assert!(domains.contains(&"gaming".into()));
        // Defaults still present.
        for expected in DEFAULT_DOMAINS {
            assert!(domains.contains(&(*expected).to_string()));
        }
    }

    #[test]
    fn duplicate_between_custom_and_default_no_duplication() {
        let custom = vec!["salud".into(), "Personal".into(), "nuevo".into()];
        let domains = available_domains(&custom);
        // 6 defaults + 1 new ("nuevo") = 7. "salud" and "personal" are duplicates.
        assert_eq!(domains.len(), 7);
        let salud_count = domains.iter().filter(|d| *d == "salud").count();
        assert_eq!(salud_count, 1);
        let personal_count = domains.iter().filter(|d| *d == "personal").count();
        assert_eq!(personal_count, 1);
    }

    #[test]
    fn invalid_domain_returns_general() {
        let available = available_domains(&[]);
        let result = validate_domain("nonexistent", &available);
        assert_eq!(result, "general");
    }

    #[test]
    fn valid_domain_returned_as_is() {
        let available = available_domains(&["crypto".into()]);
        assert_eq!(validate_domain("trabajo", &available), "trabajo");
        assert_eq!(validate_domain("crypto", &available), "crypto");
        assert_eq!(validate_domain("general", &available), "general");
    }

    #[test]
    fn validation_is_case_insensitive() {
        let available = available_domains(&[]);
        assert_eq!(validate_domain("SALUD", &available), "salud");
        assert_eq!(validate_domain("Trabajo", &available), "trabajo");
    }

    #[test]
    fn empty_and_whitespace_custom_domains_ignored() {
        let custom = vec!["".into(), "  ".into(), "valid".into()];
        let domains = available_domains(&custom);
        assert_eq!(domains.len(), 7); // 6 defaults + "valid"
        assert!(!domains.contains(&"".into()));
        assert!(domains.contains(&"valid".into()));
    }
}
