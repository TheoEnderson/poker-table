import { useEffect, useId, useRef } from 'react';
import { Invite } from './Invite';

export function InviteDialog({
  open,
  code,
  onClose,
}: {
  open: boolean;
  code: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open) {
        el.showModal();
      }
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = '';
      onClose();
    };
    el.addEventListener('close', handleClose);

    // Fallback de light-dismiss para navegadores sem suporte nativo a <dialog closedby="any">
    let removeLightDismiss: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const handleBackdropClick = (event: MouseEvent) => {
        if (event.target !== el) return;
        const rect = el.getBoundingClientRect();
        const isInsideDialog =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!isInsideDialog) {
          el.close();
        }
      };
      el.addEventListener('click', handleBackdropClick);
      removeLightDismiss = () => el.removeEventListener('click', handleBackdropClick);
    }

    return () => {
      el.removeEventListener('close', handleClose);
      removeLightDismiss?.();
    };
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      className="active-modal-dialog invite-modal-dialog"
      aria-labelledby={titleId}
      data-testid="active-invite-dialog"
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      <div className="modal-dialog-header">
        <h2 id={titleId} className="modal-dialog-title">
          Convidar para a mesa
        </h2>
        <button
          type="button"
          className="secondary modal-close-btn"
          onClick={() => dialogRef.current?.close()}
          data-testid="close-invite-dialog-btn"
          autoFocus
        >
          Fechar
        </button>
      </div>
      <p className="modal-dialog-hint">
        Novos jogadores entram sem reiniciar as fichas da mesa: basta escanear o QR Code, escolher um assento livre e aguardar a próxima mão.
      </p>
      {open && <Invite code={code} />}
    </dialog>
  );
}
