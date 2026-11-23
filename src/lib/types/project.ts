// Master project type — slim schema (kind/status/description live in knowledge node).

export type RootRole = "primary" | "documents";

/** A folder of a project; at most one is `primary` (the code), the others hold documents. */
export interface ProjectRoot {
  id:              string;
  path:            string;
  label:           string;
  role:            RootRole;
  index_documents: boolean;
  exclude:         string[];
}

export interface Project {
  id:         string;
  user_id:    string;
  name:       string;
  color:      string;
  /** Primary folder path (alias of the primary root). */
  path?:      string;
  /** Every folder of the project; at most one is `primary` (the code). */
  roots?:     ProjectRoot[];
  created_at: string;
  updated_at: string;
}
