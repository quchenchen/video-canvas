import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { createCanvas } from "@/api/canvas";
import { canvasNotice } from "@/utils/pet/notice";

export function useCreatePersonalCanvas(saveNow: () => Promise<boolean>) {
  const navigate = useNavigate();
  const inFlight = useRef(false);
  const [creatingCanvas, setCreating] = useState(false);

  const create = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setCreating(true);
    try {
      if (!(await saveNow())) {
        canvasNotice("error", "还有内容没保存上，已留在当前画布", { id: "leave-save-failed" });
        return;
      }
      const canvas = await createCanvas();
      navigate(`/canvas/${canvas.id}`);
    } catch {
      return;
    } finally {
      inFlight.current = false;
      setCreating(false);
    }
  };

  return { creatingCanvas, createCanvas: create };
}
