// Diagrams — what a diagram is made of and the rules it must meet before it is stored.
//
// A diagram is data, never code: a closed JSON document (the spec) with no HTML, script, style or URL in it.
// The app draws it with its own code, so whatever an agent writes here can only ever be drawn as text and
// shapes. Every field is checked at the boundary and every problem says where it is and how to fix it,
// because the author is usually an agent that will read the message and try again.
//
// Ids are chosen by the author and stay the same when the diagram is updated: comments, versions and links
// to the memory will hang from them. There are no coordinates: the author says what exists and how it
// connects, the layout decides where it goes.

use std::collections::HashSet;
use std::fmt;

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// The kind of entity that holds a diagram; its `content` is the spec and nothing else.
pub const KIND: &str = "diagram";
/// The only version of the spec that exists.
pub const SCHEMA_VERSION: u32 = 1;
/// Default most bytes of one spec (`ELODYNE_MAX_DIAGRAM_BYTES` in the server).
pub const DEFAULT_MAX_BYTES: usize = 256 * 1024;
/// Default most nodes in one diagram (`ELODYNE_MAX_DIAGRAM_NODES`).
pub const DEFAULT_MAX_NODES: usize = 100;
/// Default most edges in one diagram (`ELODYNE_MAX_DIAGRAM_EDGES`).
pub const DEFAULT_MAX_EDGES: usize = 200;
/// Most lanes in one diagram.
pub const MAX_LANES: usize = 12;
/// Longest id of a lane, node or edge.
pub const MAX_ID_LEN: usize = 64;
/// Longest label of a lane or a node.
pub const MAX_LABEL_CHARS: usize = 80;
/// Longest detail line under a node's label.
pub const MAX_DETAIL_CHARS: usize = 120;
/// Longest label on an edge.
pub const MAX_EDGE_LABEL_CHARS: usize = 40;
/// Most problems an error lists; the rest are only counted.
pub const MAX_PROBLEMS: usize = 20;
/// The most characters of a parser's complaint that are given back.
const MAX_MALFORMED_CHARS: usize = 200;
/// Characters of an author's text echoed back in a message.
const CLIP_CHARS: usize = 24;
/// Most known ids named in a "did you mean" hint.
const MAX_HINT_IDS: usize = 8;

/// What a diagram shows. Each type is a module of its own with its own layout; only `flow` exists so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagramType {
    /// A process: steps, decisions, branches and returns, optionally in lanes of responsibility.
    Flow,
}

/// The outline of a node. A closed catalogue: a diagram cannot bring a drawing of its own.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Shape {
    /// A plain box.
    Rect,
    /// A box with rounded corners: an ordinary step.
    #[default]
    Rounded,
    /// A pill: where something starts or ends.
    Pill,
    /// A diamond: a decision.
    Diamond,
    /// A cylinder: something stored.
    Database,
    /// A page: a document or a file.
    Document,
    /// A cloud: something outside the system.
    Cloud,
}

/// What an edge means, which decides how it is drawn.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    /// The usual way on.
    #[default]
    Normal,
    /// An alternative way.
    Branch,
    /// Something that happens on the side or later, not waited for.
    Async,
    /// A way back to an earlier step.
    Return,
    /// What happens when something fails.
    Error,
}

/// A band of responsibility: everything in it is done by the same actor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lane {
    pub id: String,
    pub label: String,
}

/// One step, decision or thing in the diagram.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub id: String,
    /// The lane it sits in; required when the diagram has lanes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lane: Option<String>,
    #[serde(default)]
    pub shape: Shape,
    pub label: String,
    /// A second, smaller line under the label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// An arrow from one node to another.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edge {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub role: Role,
}

/// A whole diagram.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiagramSpec {
    pub schema_version: u32,
    #[serde(rename = "type")]
    pub diagram_type: DiagramType,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lanes: Vec<Lane>,
    pub nodes: Vec<Node>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub edges: Vec<Edge>,
}

impl DiagramSpec {
    /// The spec as the compact JSON that is stored: same content, no spare whitespace, fields in a fixed order.
    pub fn canonical(&self) -> Result<String, DiagramError> {
        serde_json::to_string(self).map_err(|e| DiagramError::Malformed(e.to_string()))
    }
}

/// The sizes a diagram may reach. The server reads them from the environment; the defaults are here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiagramLimits {
    pub max_bytes: usize,
    pub max_nodes: usize,
    pub max_edges: usize,
}

impl Default for DiagramLimits {
    fn default() -> Self {
        Self { max_bytes: DEFAULT_MAX_BYTES, max_nodes: DEFAULT_MAX_NODES, max_edges: DEFAULT_MAX_EDGES }
    }
}

/// One thing wrong, and where.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    /// Where in the spec, like `nodes[4].lane`.
    pub path: String,
    pub message: String,
}

/// The problems found in a spec, at most `MAX_PROBLEMS`, and how many more there were.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problems {
    pub list: Vec<Problem>,
    pub more: usize,
}

impl fmt::Display for Problems {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (i, p) in self.list.iter().enumerate() {
            if i > 0 {
                writeln!(f)?;
            }
            write!(f, "- {}: {}", p.path, p.message)?;
        }
        if self.more > 0 {
            write!(f, "\n- … and {} more", self.more)?;
        }
        Ok(())
    }
}

/// Why a diagram was refused. The text of each is written for the author to fix the call.
#[derive(Debug, Error)]
pub enum DiagramError {
    #[error("the diagram is {size} bytes and the limit is {max}; split it into smaller diagrams")]
    TooLarge { size: usize, max: usize },
    #[error("the diagram is not valid JSON for its schema: {0}")]
    Malformed(String),
    #[error("the diagram does not meet its rules:\n{0}")]
    Invalid(Problems),
}

/// Reads a spec from JSON text and checks every rule. Nothing is stored here; a spec that comes back is safe
/// to keep and to draw.
pub fn validate(content: &str, limits: &DiagramLimits) -> Result<DiagramSpec, DiagramError> {
    if content.len() > limits.max_bytes {
        return Err(DiagramError::TooLarge { size: content.len(), max: limits.max_bytes });
    }
    let spec: DiagramSpec = serde_json::from_str(content).map_err(|e| DiagramError::Malformed(describe(&e)))?;
    let mut found = Collector::default();
    if spec.schema_version != SCHEMA_VERSION {
        found.add("schema_version", format!("must be {SCHEMA_VERSION}"));
    }
    check_counts(&spec, limits, &mut found);
    let lanes = check_lanes(&spec, &mut found);
    let nodes = check_nodes(&spec, &lanes, &mut found);
    check_edges(&spec, &nodes, &mut found);
    found.finish(spec)
}

/// Gathers problems up to a cap, so a hopeless diagram does not produce a wall of text.
#[derive(Default)]
struct Collector {
    list: Vec<Problem>,
    more: usize,
}

impl Collector {
    fn add(&mut self, path: impl Into<String>, message: impl Into<String>) {
        if self.list.len() < MAX_PROBLEMS {
            self.list.push(Problem { path: path.into(), message: message.into() });
        } else {
            self.more += 1;
        }
    }

    fn finish(self, spec: DiagramSpec) -> Result<DiagramSpec, DiagramError> {
        if self.list.is_empty() {
            Ok(spec)
        } else {
            Err(DiagramError::Invalid(Problems { list: self.list, more: self.more }))
        }
    }
}

fn check_counts(spec: &DiagramSpec, limits: &DiagramLimits, found: &mut Collector) {
    if spec.nodes.is_empty() {
        found.add("nodes", "needs at least one node");
    }
    if spec.nodes.len() > limits.max_nodes {
        found.add("nodes", format!("has {} nodes and the limit is {}; split the diagram or leave out detail", spec.nodes.len(), limits.max_nodes));
    }
    if spec.edges.len() > limits.max_edges {
        found.add("edges", format!("has {} edges and the limit is {}; split the diagram or leave out detail", spec.edges.len(), limits.max_edges));
    }
    if spec.lanes.len() > MAX_LANES {
        found.add("lanes", format!("has {} lanes and the limit is {MAX_LANES}", spec.lanes.len()));
    }
}

/// Checks the lanes and returns their ids.
fn check_lanes<'a>(spec: &'a DiagramSpec, found: &mut Collector) -> HashSet<&'a str> {
    let mut seen = HashSet::new();
    for (i, lane) in spec.lanes.iter().enumerate() {
        check_id(&format!("lanes[{i}].id"), &lane.id, found);
        check_text(&format!("lanes[{i}].label"), &lane.label, MAX_LABEL_CHARS, true, found);
        if !seen.insert(lane.id.as_str()) {
            found.add(format!("lanes[{i}].id"), format!("another lane already has the id '{}'", clip(&lane.id)));
        }
    }
    seen
}

/// Checks the nodes and returns their ids.
fn check_nodes<'a>(spec: &'a DiagramSpec, lanes: &HashSet<&str>, found: &mut Collector) -> HashSet<&'a str> {
    let mut seen = HashSet::new();
    for (i, node) in spec.nodes.iter().enumerate() {
        check_id(&format!("nodes[{i}].id"), &node.id, found);
        check_text(&format!("nodes[{i}].label"), &node.label, MAX_LABEL_CHARS, true, found);
        if let Some(detail) = &node.detail {
            check_text(&format!("nodes[{i}].detail"), detail, MAX_DETAIL_CHARS, false, found);
        }
        if !seen.insert(node.id.as_str()) {
            found.add(format!("nodes[{i}].id"), format!("another node already has the id '{}'", clip(&node.id)));
        }
        match &node.lane {
            Some(lane) if !lanes.contains(lane.as_str()) => {
                found.add(format!("nodes[{i}].lane"), format!("there is no lane '{}'; {}", clip(lane), known("lanes are", spec.lanes.iter().map(|l| l.id.as_str()))));
            }
            None if !lanes.is_empty() => {
                found.add(format!("nodes[{i}].lane"), format!("is missing: the diagram has lanes, so every node sits in one; {}", known("lanes are", spec.lanes.iter().map(|l| l.id.as_str()))));
            }
            _ => {}
        }
    }
    seen
}

fn check_edges(spec: &DiagramSpec, nodes: &HashSet<&str>, found: &mut Collector) {
    let mut seen = HashSet::new();
    for (i, edge) in spec.edges.iter().enumerate() {
        check_id(&format!("edges[{i}].id"), &edge.id, found);
        if !seen.insert(edge.id.as_str()) {
            found.add(format!("edges[{i}].id"), format!("another edge already has the id '{}'", clip(&edge.id)));
        }
        if let Some(label) = &edge.label {
            check_text(&format!("edges[{i}].label"), label, MAX_EDGE_LABEL_CHARS, false, found);
        }
        for (end, id) in [("from", &edge.from), ("to", &edge.to)] {
            if !nodes.contains(id.as_str()) {
                found.add(format!("edges[{i}].{end}"), format!("there is no node '{}'; {}", clip(id), known("nodes are", spec.nodes.iter().map(|n| n.id.as_str()))));
            }
        }
        if edge.from == edge.to {
            found.add(format!("edges[{i}]"), "starts and ends at the same node; an arrow must join two different nodes");
        }
    }
}

/// An id is 1 to `MAX_ID_LEN` characters: lowercase letters, digits, `_` or `-`, starting with a letter or digit.
fn check_id(path: &str, id: &str, found: &mut Collector) {
    let mut chars = id.chars();
    let first_ok = chars.next().is_some_and(|c| matches!(c, 'a'..='z' | '0'..='9'));
    let rest_ok = chars.all(|c| matches!(c, 'a'..='z' | '0'..='9' | '_' | '-'));
    if !first_ok || !rest_ok || id.chars().count() > MAX_ID_LEN {
        found.add(
            path,
            format!("'{}' is not a valid id; use 1 to {MAX_ID_LEN} lowercase letters, digits, '_' or '-', starting with a letter or digit", clip(id)),
        );
    }
}

/// A label is plain text on one line: no control or invisible characters, not empty when required, not too long.
fn check_text(path: &str, text: &str, max_chars: usize, required: bool, found: &mut Collector) {
    if required && text.trim().is_empty() {
        found.add(path, "must not be empty");
        return;
    }
    let len = text.chars().count();
    if len > max_chars {
        found.add(path, format!("is {len} characters and the limit is {max_chars}; shorten it"));
    }
    if text.chars().any(|c| c.is_control() || is_invisible(c)) {
        found.add(path, "contains a line break, a control character or an invisible character; use plain text on one line");
    }
}

/// Characters that draw nothing or reorder the text around them.
fn is_invisible(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

/// A parser's complaint, safe to hand back: serde quotes the author's own text (an unknown key, a bad variant),
/// so it is shortened and cleaned like any other text of theirs.
fn describe(error: &serde_json::Error) -> String {
    let text = error.to_string();
    let mut out: String = text.chars().take(MAX_MALFORMED_CHARS).map(|c| if c.is_control() || is_invisible(c) { '?' } else { c }).collect();
    if text.chars().count() > MAX_MALFORMED_CHARS {
        out.push('…');
    }
    out
}

/// The author's text, shortened and with anything odd turned into `?`, to put in a message safely.
fn clip(text: &str) -> String {
    let mut out: String = text.chars().take(CLIP_CHARS).map(|c| if c.is_control() || is_invisible(c) { '?' } else { c }).collect();
    if text.chars().count() > CLIP_CHARS {
        out.push('…');
    }
    out
}

/// "lanes are a, b, c" — the ids the author could have meant, a few of them.
fn known<'a>(what: &str, ids: impl Iterator<Item = &'a str>) -> String {
    let all: Vec<&str> = ids.collect();
    if all.is_empty() {
        return format!("{what} none");
    }
    let shown: Vec<String> = all.iter().take(MAX_HINT_IDS).map(|id| clip(id)).collect();
    let tail = if all.len() > MAX_HINT_IDS { ", …" } else { "" };
    format!("{what} {}{tail}", shown.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn limits() -> DiagramLimits {
        DiagramLimits::default()
    }

    fn good() -> Value {
        json!({
            "schema_version": 1,
            "type": "flow",
            "lanes": [{ "id": "claude", "label": "Claude Code" }, { "id": "core", "label": "Server" }],
            "nodes": [
                { "id": "ask", "lane": "claude", "shape": "pill", "label": "Asks", "detail": "in the terminal" },
                { "id": "save", "lane": "core", "label": "Saves" },
                { "id": "db", "lane": "core", "shape": "database", "label": "Memory" }
            ],
            "edges": [
                { "id": "e1", "from": "ask", "to": "save", "label": "call" },
                { "id": "e2", "from": "save", "to": "db", "role": "async" }
            ]
        })
    }

    fn check(v: &Value) -> Result<DiagramSpec, DiagramError> {
        validate(&v.to_string(), &limits())
    }

    /// The paths of every problem, or an empty list when it is valid.
    fn paths(v: &Value) -> Vec<String> {
        match check(v) {
            Err(DiagramError::Invalid(p)) => p.list.into_iter().map(|x| x.path).collect(),
            Err(other) => vec![format!("not a list of problems: {other}")],
            Ok(_) => vec![],
        }
    }

    #[test]
    fn a_good_diagram_is_accepted_and_keeps_its_content() {
        let spec = check(&good()).unwrap();
        assert_eq!(spec.nodes.len(), 3);
        assert_eq!(spec.nodes[0].shape, Shape::Pill);
        assert_eq!(spec.edges[1].role, Role::Async);
    }

    #[test]
    fn what_is_left_out_takes_its_default() {
        let spec = check(&good()).unwrap();
        assert_eq!(spec.nodes[1].shape, Shape::Rounded);
        assert_eq!(spec.edges[0].role, Role::Normal);
        let bare = json!({ "schema_version": 1, "type": "flow", "nodes": [{ "id": "a", "label": "A" }] });
        let spec = check(&bare).unwrap();
        assert!(spec.lanes.is_empty() && spec.edges.is_empty());
    }

    #[test]
    fn the_canonical_text_reads_back_as_the_same_diagram() {
        let spec = check(&good()).unwrap();
        let again = validate(&spec.canonical().unwrap(), &limits()).unwrap();
        assert_eq!(spec, again);
    }

    #[test]
    fn a_field_the_schema_does_not_know_is_refused_by_name() {
        let mut v = good();
        v["nodes"][0]["colour"] = json!("red");
        match check(&v) {
            Err(DiagramError::Malformed(m)) => assert!(m.contains("colour"), "{m}"),
            other => panic!("expected Malformed, got {other:?}"),
        }
        let mut v = good();
        v["href"] = json!("https://example.com");
        assert!(matches!(check(&v), Err(DiagramError::Malformed(_))));
    }

    #[test]
    fn a_shape_outside_the_catalogue_is_refused() {
        let mut v = good();
        v["nodes"][0]["shape"] = json!("<svg onload=alert(1)>");
        assert!(matches!(check(&v), Err(DiagramError::Malformed(_))));
    }

    #[test]
    fn text_that_is_not_json_is_malformed() {
        assert!(matches!(validate("not json", &limits()), Err(DiagramError::Malformed(_))));
        assert!(matches!(validate("", &limits()), Err(DiagramError::Malformed(_))));
    }

    #[test]
    fn the_schema_version_must_be_the_one_that_exists() {
        let mut v = good();
        v["schema_version"] = json!(2);
        assert_eq!(paths(&v), vec!["schema_version"]);
    }

    #[test]
    fn a_diagram_needs_a_node() {
        let v = json!({ "schema_version": 1, "type": "flow", "nodes": [] });
        assert_eq!(paths(&v), vec!["nodes"]);
    }

    #[test]
    fn ids_must_be_lowercase_words_and_unique() {
        for bad in ["", "Upper", "has space", "-start", "tab\there", "ñandú"] {
            let mut v = good();
            v["nodes"][0]["id"] = json!(bad);
            v["edges"][0]["from"] = json!(bad);
            assert!(paths(&v).contains(&"nodes[0].id".to_string()), "id {bad:?} was accepted");
        }
        let mut v = good();
        v["nodes"][0]["id"] = json!("x".repeat(MAX_ID_LEN + 1));
        assert!(paths(&v).contains(&"nodes[0].id".to_string()));
        let mut v = good();
        v["nodes"][1]["id"] = json!("ask");
        assert!(paths(&v).contains(&"nodes[1].id".to_string()));
        let mut v = good();
        v["edges"][1]["id"] = json!("e1");
        assert!(paths(&v).contains(&"edges[1].id".to_string()));
        let mut v = good();
        v["lanes"][1]["id"] = json!("claude");
        assert!(paths(&v).contains(&"lanes[1].id".to_string()));
    }

    #[test]
    fn lanes_are_checked_against_the_nodes() {
        let mut v = good();
        v["nodes"][0]["lane"] = json!("nowhere");
        let err = check(&v).unwrap_err().to_string();
        assert!(err.contains("nodes[0].lane") && err.contains("lanes are claude, core"), "{err}");
        let mut v = good();
        v["nodes"][1].as_object_mut().unwrap().remove("lane");
        assert_eq!(paths(&v), vec!["nodes[1].lane"]);
        // With no lanes at all a node may stay without one, but not name one.
        let mut v = good();
        v.as_object_mut().unwrap().remove("lanes");
        assert_eq!(paths(&v), vec!["nodes[0].lane", "nodes[1].lane", "nodes[2].lane"]);
        for n in v["nodes"].as_array_mut().unwrap() {
            n.as_object_mut().unwrap().remove("lane");
        }
        assert!(check(&v).is_ok());
    }

    #[test]
    fn an_edge_must_join_two_different_existing_nodes() {
        let mut v = good();
        v["edges"][0]["to"] = json!("ghost");
        let err = check(&v).unwrap_err().to_string();
        assert!(err.contains("edges[0].to") && err.contains("nodes are ask, save, db"), "{err}");
        let mut v = good();
        v["edges"][0]["to"] = json!("ask");
        assert_eq!(paths(&v), vec!["edges[0]"]);
    }

    #[test]
    fn labels_are_plain_text_on_one_line() {
        let mut v = good();
        v["nodes"][0]["label"] = json!("   ");
        assert_eq!(paths(&v), vec!["nodes[0].label"]);
        let mut v = good();
        v["nodes"][0]["label"] = json!("x".repeat(MAX_LABEL_CHARS + 1));
        assert_eq!(paths(&v), vec!["nodes[0].label"]);
        let mut v = good();
        v["nodes"][0]["detail"] = json!("x".repeat(MAX_DETAIL_CHARS + 1));
        assert_eq!(paths(&v), vec!["nodes[0].detail"]);
        let mut v = good();
        v["edges"][0]["label"] = json!("x".repeat(MAX_EDGE_LABEL_CHARS + 1));
        assert_eq!(paths(&v), vec!["edges[0].label"]);
        for odd in ["two\nlines", "bell\u{7}", "zero\u{200b}width", "flip\u{202e}text", "mark\u{feff}"] {
            let mut v = good();
            v["nodes"][0]["label"] = json!(odd);
            assert_eq!(paths(&v), vec!["nodes[0].label"], "label {odd:?} was accepted");
        }
        let mut v = good();
        v["nodes"][0]["label"] = json!("Revisión <b>legal</b> & \"aprobación\" — ¿sí?");
        assert!(check(&v).is_ok(), "markup is plain text here: it is only ever drawn as text");
    }

    #[test]
    fn the_sizes_have_a_ceiling() {
        let tight = DiagramLimits { max_bytes: 10_000, max_nodes: 2, max_edges: 1 };
        let err = validate(&good().to_string(), &tight).unwrap_err().to_string();
        assert!(err.contains("nodes") && err.contains("edges"), "{err}");
        let tiny = DiagramLimits { max_bytes: 20, ..limits() };
        assert!(matches!(validate(&good().to_string(), &tiny), Err(DiagramError::TooLarge { max: 20, .. })));
        let mut v = good();
        let lanes: Vec<Value> = (0..=MAX_LANES).map(|i| json!({ "id": format!("l{i}"), "label": "L" })).collect();
        v["lanes"] = json!(lanes);
        assert!(paths(&v).contains(&"lanes".to_string()));
    }

    #[test]
    fn the_list_of_problems_is_capped_and_the_rest_counted() {
        let nodes: Vec<Value> = (0..40).map(|_| json!({ "id": "BAD", "label": "" })).collect();
        let v = json!({ "schema_version": 1, "type": "flow", "nodes": nodes });
        match check(&v) {
            Err(DiagramError::Invalid(p)) => {
                assert_eq!(p.list.len(), MAX_PROBLEMS);
                assert!(p.more > 0);
                assert!(p.to_string().contains("more"));
            }
            other => panic!("expected Invalid, got {other:?}"),
        }
    }

    #[test]
    fn what_the_author_wrote_is_cleaned_before_it_is_echoed() {
        let mut v = good();
        v["nodes"][0]["lane"] = json!("evil\nlane\u{202e}with a very long name that goes on");
        let err = check(&v).unwrap_err().to_string();
        assert!(!err.contains('\u{202e}'), "{err:?}");
        assert!(err.contains("evil?lane?with a very"), "{err}");
        assert!(err.contains('…'), "{err}");
        assert_eq!(err.matches('\n').count(), 1, "only the line break before the list: {err:?}");
    }

    #[test]
    fn a_parser_complaint_is_cleaned_and_cut_like_the_rest() {
        let mut v = good();
        let key = format!("evil\nkey\u{202e}{}", "x".repeat(5000));
        v["nodes"][0][key] = json!(1);
        let Err(DiagramError::Malformed(message)) = check(&v) else { panic!("expected Malformed") };
        assert!(message.chars().count() <= MAX_MALFORMED_CHARS + 1, "{} chars", message.chars().count());
        assert!(!message.contains('\n') && !message.contains('\u{202e}'), "{message:?}");
        assert!(message.contains("unknown field"), "{message}");
    }
}
