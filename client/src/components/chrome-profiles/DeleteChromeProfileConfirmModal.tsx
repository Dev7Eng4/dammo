import { Trans, useTranslation } from 'react-i18next';
import { Button, Modal } from '../ui';

interface DeleteChromeProfileConfirmModalProps {
  open: boolean;
  /** Names of the profiles to delete. */
  names: string[];
  deleting?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteChromeProfileConfirmModal({
  open,
  names,
  deleting,
  onClose,
  onConfirm,
}: DeleteChromeProfileConfirmModalProps) {
  const { t } = useTranslation(['browser', 'common']);

  return (
    <Modal
      open={open}
      onClose={deleting ? () => undefined : onClose}
      title={t('chrome.delete.title')}
      className="max-w-sm"
      footer={
        <>
          <Button variant="outlined" size="sm" className="rounded-lg" onClick={onClose} disabled={deleting}>
            {t('common:actions.cancel')}
          </Button>
          <Button variant="danger" size="sm" className="rounded-lg" onClick={onConfirm} disabled={deleting}>
            {deleting ? t('common:actions.deleting') : t('common:actions.delete')}
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-sm text-neutral-300">
        {names.length === 1 ? (
          <p>
            <Trans
              i18nKey="chrome.delete.body"
              ns="browser"
              values={{ name: names[0] }}
              components={{ name: <span className="font-medium text-neutral-100" /> }}
            />
          </p>
        ) : (
          <>
            <p>{t('chrome.delete.bodyMany', { count: names.length })}</p>
            <ul className="max-h-40 list-disc space-y-0.5 overflow-auto pl-5 font-medium text-neutral-100">
              {names.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </>
        )}
        <p className="text-xs text-danger">{t('chrome.delete.warning')}</p>
      </div>
    </Modal>
  );
}
