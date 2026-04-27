export type Vec2 = [number, number];

export interface Rect {
  pos: Vec2;
  size: Vec2;
}

export interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}
