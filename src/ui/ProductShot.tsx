import fs from "node:fs";
import path from "node:path";
import type { ProductId } from "@/src/lib/products";
import { ProductSketch } from "./ProductSketch";

const alt: Record<ProductId, string> = {
  devflow: "DevFlow's start screen: drop a brief or write it, choose how supervised the run is and how thorough the delivery, then start.",
  agentcanvas: "AgentCanvas's home screen: a field to name a new workflow and a gallery of 28 starter templates grouped by use.",
  matura: "Matura's tenant portal for a demo organisation: member, invitation, app and workspace counts, with a sidebar for members, invitations, app access, workspaces and roles.",
};

/**
 * The product's real screenshot (public/screens/<id>.webp, made by scripts/capture-screens.mjs) when
 * there is one, otherwise the schematic sketch.
 */
export function ProductShot({ id, color }: { id: ProductId; color: string }) {
  const file = path.join(process.cwd(), "public", "screens", `${id}.webp`);
  if (!fs.existsSync(file)) return <ProductSketch id={id} color={color} />;
  return (
    <figure style={{ margin: 0 }}>
      <img
        src={`/screens/${id}.webp`}
        width={1280}
        height={800}
        alt={alt[id]}
        decoding="async"
        style={{ width: "100%", height: "auto", display: "block", borderRadius: 10, border: "1px solid var(--rule)", boxShadow: "0 18px 40px -22px rgba(21,24,29,0.35)" }}
      />
      <figcaption className="small muted" style={{ marginTop: 8 }}>
        A real screenshot from the hosted demo.
      </figcaption>
    </figure>
  );
}
