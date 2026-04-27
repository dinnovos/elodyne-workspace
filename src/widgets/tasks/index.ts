import type { WidgetDefinition } from "../../canvas/registry/types";
import { TasksWidget } from "./TasksWidget";

export { TasksWidget };

export const tasksDefinition: WidgetDefinition = {
  type: "tasks",
  label: "Tareas",
  icon: "☑",
  defaultSize: [700, 520],
  minSize: [480, 340],
  component: TasksWidget,
};
