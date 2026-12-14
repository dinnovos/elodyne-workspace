import { TerminalWidget } from "../terminal/TerminalWidget";
import type { WidgetProps } from "../../canvas/registry/types";

/** The plain terminal: the same shell as the agent widget, without the conversation side. */
export function ShellWidget(props: WidgetProps) {
  return <TerminalWidget {...props} plain />;
}
