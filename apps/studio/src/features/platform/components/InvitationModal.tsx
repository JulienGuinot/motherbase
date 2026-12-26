import { Copy } from 'lucide-react';
import type { ConsoleInvitation } from '@/shared/lib/api';
import { useToast } from '@/shared/lib/toast';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/shared/ui/Modal';

/** The link of an invitation nobody could mail: the owner passes it on. */
export function InvitationModal({ email, invitation, onClose }: { email: string; invitation: ConsoleInvitation; onClose: () => void }) {
  const toast = useToast();

  async function copy() {
    await navigator.clipboard.writeText(invitation.link);
    toast.push({ kind: 'success', title: 'Link copied' });
  }

  return (
    <Modal onClose={onClose} width="560px">
      <ModalHeader title={`Send this link to ${email}`} description={`It was not emailed: ${invitation.mailError}.`} />
      <ModalBody className="space-y-3">
        <input className="input mono" readOnly value={invitation.link} aria-label="Invitation link" onFocus={event => event.target.select()} />
        <p className="text-[12px]" style={{ color: 'var(--text-mute)' }}>
          Whoever opens it chooses the password of this account. It works once, until{' '}
          {new Date(invitation.expiresAt).toLocaleString()}, and is not shown again.
        </p>
      </ModalBody>
      <ModalFooter>
        <button type="button" onClick={onClose} className="btn">Done</button>
        <button type="button" onClick={() => void copy()} className="btn btn-primary"><Copy size={12} /> Copy link</button>
      </ModalFooter>
    </Modal>
  );
}
