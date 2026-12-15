// One icon per kind of entity, in the kind's own color. Decorative: the label always sits next to it.

import {
  BookOpen, Box, Bug, Circle, CircleCheck, CircleHelp, FileText, Lightbulb, ListChecks, Quote, Route, User, Workflow,
  type LucideIcon,
} from "lucide-react";
import { kindColor, own } from "../history/format";
import type { EntityKindKey } from "../kinds";

const KIND_ICON: Record<EntityKindKey, LucideIcon> = {
  idea: Lightbulb, decision: CircleCheck, question: CircleHelp, task: ListChecks, error: Bug, lesson: BookOpen,
  plan: Route, requirement: FileText, source: Quote, person: User, component: Box, diagram: Workflow,
};

export const ICON_PX = 14;

export function KindIcon({ kind, size = ICON_PX }: { kind: string; size?: number }) {
  const Icon = own(KIND_ICON, kind) ?? Circle;
  return <Icon size={size} aria-hidden="true" className="tb-icon" style={{ color: kindColor(kind) }} />;
}
