// Test double of what the terminal does around the conversation panel: the rail holds the tabs and their counts and
// the panel shows the open one. Tests render this where they used to render the panel alone.

import { useState, type ComponentProps } from "react";
import { useConversationItems } from "../conversations/useConversationItems";
import { ConversationPanel as Panel, panelTabs, type Tab } from "./ConversationPanel";
import { PanelRail } from "./PanelRail";
import { summarize } from "./savedSummary";

export function ConversationPanel(props: Omit<ComponentProps<typeof Panel>, "tab" | "onTab" | "railId" | "saved">) {
  const [tab, setTab] = useState<Tab>("saved");
  const saved = useConversationItems(props.conversation.entity_id, true);
  const summary = summarize(saved.items ?? [], e => e.status);
  return (
    <>
      <PanelRail id="rail" tabs={panelTabs(props.projectId, Boolean(props.onOpenFile))} active={tab} panelOpen
        counts={{ open: summary.open, doubts: summary.doubts }} onTab={setTab} />
      <Panel {...props} saved={saved} tab={tab} onTab={setTab} railId="rail" />
    </>
  );
}
