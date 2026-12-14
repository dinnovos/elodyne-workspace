import { registry } from "../canvas/registry/registry";
import { terminalDefinition }  from "./terminal";
import { shellDefinition }     from "./shell";
import { noteDefinition }      from "./note";
import { settingsDefinition }  from "./settings";
import { historyDefinition }   from "./history";
import { reviewDefinition }    from "./review";
import { conversationsDefinition } from "./conversations";
import { projectsDefinition } from "./projects";
import { sourcesDefinition } from "./sources";
// The order here is the order of the buttons in the bottom bar (each desktop kind shows its own
// subset): the hub first on the main desktop, then the widgets used most, settings last.
registry.register(projectsDefinition);
registry.register(terminalDefinition);
registry.register(shellDefinition);
registry.register(noteDefinition);
registry.register(historyDefinition);
registry.register(conversationsDefinition);
registry.register(sourcesDefinition);
registry.register(reviewDefinition);
registry.register(settingsDefinition);
