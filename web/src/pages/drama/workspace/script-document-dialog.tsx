import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { ScriptDocumentBinding } from "@/utils/drama/script-document";
import { useWorkspace } from "./context";
import { EpisodeDoc } from "./script-area";
import { ProjectDoc } from "./project-doc";

export default function ScriptDocumentDialog({
  doc,
  onClose,
}: {
  doc: ScriptDocumentBinding;
  onClose: () => void;
}) {
  const { save } = useWorkspace();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && save !== "saving") onClose();
      }}
    >
      <DialogContent className="drama-theme flex h-[85dvh] w-[min(94vw,1100px)] max-w-none flex-col overflow-hidden p-0 sm:max-w-none">
        <DialogTitle className="border-border border-b px-6 py-3 text-sm">剧本文稿</DialogTitle>
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          {doc.doc === "episode" ? (
            <EpisodeDoc no={doc.episode} onGenerate={undefined} sceneId={doc.scene} />
          ) : (
            <ProjectDoc doc={doc.doc} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
