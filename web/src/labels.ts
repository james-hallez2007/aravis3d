// Names on the map as crisp HTML tags (summits with their altitude, routes with a leader line).
// Tags never overlap (the most important one wins) and hide behind mountains.
// HTML text stays sharp on any screen, unlike text drawn into the 3D picture.
import * as Cesium from "cesium";

export interface MapLabel {
  key: string;
  kind: "summit" | "route";
  position: Cesium.Cartesian3; // the point the tag belongs to
  html: string;
  priority: number; // higher wins when tags overlap
  maxDistance: number; // metres from the camera
  selected?: boolean;
  onClick?: () => void;
}

interface Item {
  label: MapLabel;
  node: HTMLElement;
  w: number;
  h: number;
  hidden: boolean; // behind the terrain (last check)
}

const GAP = { summit: 10, route: 34 }; // pixels between the point and the bottom of the tag
const PAD = 3;
const CHECKS_PER_FRAME = 4;

export class LabelLayer {
  private readonly root: HTMLDivElement;
  private readonly items = new Map<string, Item>();
  private readonly scene: Cesium.Scene;
  private cursor = 0;
  private pos = new Cesium.Cartesian2();

  constructor(private readonly viewer: Cesium.Viewer) {
    this.scene = viewer.scene;
    this.root = document.createElement("div");
    this.root.className = "map-labels";
    viewer.container.append(this.root);
    this.scene.postRender.addEventListener(() => this.update());
    viewer.camera.moveEnd.addEventListener(() => this.checkAll());
    this.scene.globe.tileLoadProgressEvent.addEventListener((n: number) => n === 0 && this.checkAll());
  }

  /** Replaces the set of tags (keeps the nodes of tags that stay). */
  set(labels: MapLabel[]) {
    const keep = new Set(labels.map((l) => l.key));
    for (const [key, it] of this.items) {
      if (!keep.has(key)) {
        it.node.remove();
        this.items.delete(key);
      }
    }
    for (const label of labels) {
      let it = this.items.get(label.key);
      if (!it) {
        const node = document.createElement(label.onClick ? "button" : "div");
        node.className = `map-label ${label.kind}`;
        if (label.onClick) (node as HTMLButtonElement).type = "button";
        this.root.append(node);
        it = { label, node, w: 0, h: 0, hidden: false };
        this.items.set(label.key, it);
        node.addEventListener("click", () => it!.label.onClick?.());
      }
      if (it.label.html !== label.html || !it.w) {
        it.node.innerHTML = label.html;
        it.w = it.node.offsetWidth;
        it.h = it.node.offsetHeight;
      }
      it.node.classList.toggle("selected", !!label.selected);
      it.label = label;
    }
    this.checkAll();
    this.scene.requestRender();
  }

  set visible(on: boolean) {
    this.root.hidden = !on;
  }

  /** Is the point hidden by the terrain, seen from the camera? */
  private occluded(p: Cesium.Cartesian3): boolean {
    const cam = this.viewer.camera.positionWC;
    const dir = Cesium.Cartesian3.subtract(p, cam, new Cesium.Cartesian3());
    const dist = Cesium.Cartesian3.magnitude(dir);
    Cesium.Cartesian3.divideByScalar(dir, dist, dir);
    const hit = this.scene.globe.pick(new Cesium.Ray(cam, dir), this.scene);
    if (!hit) return false;
    return Cesium.Cartesian3.distance(cam, hit) < dist - (25 + dist * 0.01);
  }

  private onScreen(it: Item): boolean {
    const cam = this.viewer.camera.positionWC;
    if (Cesium.Cartesian3.distance(cam, it.label.position) > it.label.maxDistance) return false;
    return !!Cesium.SceneTransforms.worldToWindowCoordinates(this.scene, it.label.position, this.pos);
  }

  /** Re-checks every tag on screen against the terrain (after a move, or when tiles finish loading). */
  checkAll() {
    for (const it of this.items.values()) if (this.onScreen(it)) it.hidden = this.occluded(it.label.position);
    this.scene.requestRender();
  }

  private update() {
    if (this.root.hidden) return;
    const all = [...this.items.values()];
    // a few occlusion checks per frame while moving, round-robin
    for (let k = 0; k < Math.min(CHECKS_PER_FRAME, all.length); k++) {
      const it = all[(this.cursor + k) % all.length];
      if (this.onScreen(it)) it.hidden = this.occluded(it.label.position);
    }
    this.cursor = (this.cursor + CHECKS_PER_FRAME) % Math.max(1, all.length);

    const cam = this.viewer.camera.positionWC;
    const w = this.scene.canvas.clientWidth, h = this.scene.canvas.clientHeight;
    const placed: [number, number, number, number][] = [];
    all.sort((a, b) => (b.label.selected ? 1e9 : b.label.priority) - (a.label.selected ? 1e9 : a.label.priority));
    for (const it of all) {
      const l = it.label;
      let show = !it.hidden && Cesium.Cartesian3.distance(cam, l.position) <= l.maxDistance;
      let x = 0, y = 0;
      if (show) {
        const s = Cesium.SceneTransforms.worldToWindowCoordinates(this.scene, l.position, this.pos);
        if (!s || s.x < -50 || s.y < 0 || s.x > w + 50 || s.y > h + 60) show = false;
        else {
          x = s.x - it.w / 2;
          y = s.y - GAP[l.kind] - it.h;
          const box: [number, number, number, number] = [x - PAD, y - PAD, x + it.w + PAD, y + it.h + PAD + GAP[l.kind]];
          if (placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) show = false;
          else placed.push(box);
        }
      }
      if (show) {
        it.node.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        if (it.node.hidden) it.node.hidden = false;
      } else if (!it.node.hidden) it.node.hidden = true;
    }
  }
}
