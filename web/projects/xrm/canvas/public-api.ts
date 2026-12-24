// Y14-T1 — the designer every kind of screen is built in: its frame, the
// canvas that draws the thing itself (selection, drag and drop, unlimited
// undo and redo as Y1 edit commands, other editors' presence), what can be
// added to it, and the settings of the chosen part.
export { DesignerComponent, designError } from './designer.component';
export type { DesignDevice } from './designer.component';
export { CanvasComponent, PartDirective, PartsComponent, afterRemoval, flatten, moveCommand, plainName } from './canvas.component';
export type { CanvasNode, CanvasPresence, Dragged, Nudge, PlacedNode } from './canvas.component';
export { PartSettingsComponent } from './part-settings.component';
export type { PartField } from './part-settings.component';
export { DesignChecksComponent } from './design-checks.component';
export type { DesignCheck } from './design-checks.component';
export { ToolListComponent } from './tool-list.component';
export type { Tool, ToolPicture } from './tool-list.component';
export { OrderedChoiceComponent } from './ordered-choice.component';
export { CommandStack } from './command-stack';
export { applyCommand, escapeSegment, inverseOf, valueAt } from './commands';
export type { EditCommand } from './commands';
// M2-T1 — graph mode: nodes placed freely, edges between typed ports.
export { GraphCanvasComponent } from './graph-canvas.component';
export {
  CARD, ON_ERROR_PORT, cardHeight, checkConnection, connectCommand, droppableInputs, edgeKey, ensureLists, freshId,
  groupBox, moveNodeCommand, outputsOf, portPoint, portsCompatible, reaches, removeNodeCommands, wireMiddle, wirePath,
} from './graph';
export type {
  GraphDoc, GraphDocEdge, GraphDocGroup, GraphDocNode, GraphDocNote, GraphNodeKind, GraphNodeMark, GraphPortSpec, PortRef, Refusal,
} from './graph';
export { Wanted } from './wanted';
