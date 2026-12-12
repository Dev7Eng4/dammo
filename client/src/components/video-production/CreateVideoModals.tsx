import { useTranslation } from 'react-i18next';
import { fetchChannelVideoMotion, type ChannelVideoMotionState } from '../../api/videoProduction';
import { Button, Modal } from '../ui';

export type CreateVideoReadiness = ChannelVideoMotionState['readiness'];

/** What the video still lacks before "Tạo video"; `null` when the check itself failed. */
export async function loadCreateVideoReadiness(channelId: string, videoId: string): Promise<CreateVideoReadiness | null> {
  try {
    return (await fetchChannelVideoMotion(channelId, videoId)).readiness ?? null;
  } catch {
    return null;
  }
}

/** Every image is there and every clip the channel's video type wants is made: create without asking. */
export function isCreateVideoReady(readiness: CreateVideoReadiness | null): boolean {
  return Boolean(readiness && readiness.missingImages.length === 0 && readiness.missingClips.length === 0);
}

function sceneList(indexes: number[]): string {
  const shown = indexes.slice(0, 12).map((index) => index + 1).join(', ');
  return indexes.length > 12 ? `${shown}…` : shown;
}

interface CreateVideoConfirmModalProps {
  open: boolean;
  creating?: boolean;
  /** What is missing; without it (check failed) the modal asks the generic question. */
  readiness?: CreateVideoReadiness | null;
  onClose: () => void;
  onConfirm: () => void;
}

export function CreateVideoConfirmModal({
  open,
  creating,
  readiness,
  onClose,
  onConfirm,
}: CreateVideoConfirmModalProps) {
  const { t } = useTranslation('factory');
  const { t: tCommon } = useTranslation('common');
  const missingImages = readiness?.missingImages ?? [];
  const missingClips = readiness?.missingClips ?? [];
  const incomplete = missingImages.length > 0 || missingClips.length > 0;

  return (
    <Modal
      open={open}
      onClose={creating ? () => undefined : onClose}
      title={t(incomplete ? 'production.createVideo.incompleteTitle' : 'production.createVideo.confirmTitle')}
      className="max-w-sm"
      footer={
        <>
          <Button
            variant="outlined"
            size="sm"
            className="rounded-lg"
            onClick={onClose}
            disabled={creating}
          >
            {tCommon('actions.cancel')}
          </Button>
          <Button size="sm" className="rounded-lg" onClick={onConfirm} disabled={creating}>
            {creating
              ? t('production.createVideo.confirmSending')
              : incomplete
                ? t('production.createVideo.createAnyway')
                : tCommon('actions.yes')}
          </Button>
        </>
      }
    >
      {incomplete ? (
        <div className="space-y-2 text-sm text-neutral-300">
          {missingImages.length > 0 ? (
            <p>
              {t('production.createVideo.incompleteImages', {
                count: missingImages.length,
                scenes: sceneList(missingImages),
              })}
            </p>
          ) : null}
          {missingClips.length > 0 ? (
            <p>
              {t('production.createVideo.incompleteClips', {
                count: missingClips.length,
                total: readiness?.clipsWanted ?? missingClips.length,
                scenes: sceneList(missingClips),
              })}
            </p>
          ) : null}
          <p className="text-foreground">{t('production.createVideo.incompleteAsk')}</p>
        </div>
      ) : (
        <p className="text-sm text-neutral-300">{t('production.createVideo.confirmBody')}</p>
      )}
    </Modal>
  );
}
interface CreateVideoErrorModalProps {
  message: string | null;
  onClose: () => void;
}

export function CreateVideoErrorModal({ message, onClose }: CreateVideoErrorModalProps) {
  const { t } = useTranslation('factory');
  const { t: tCommon } = useTranslation('common');

  return (
    <Modal
      open={message != null}
      onClose={onClose}
      title={t('production.createVideo.errorTitle')}
      className="max-w-sm"
      footer={
        <Button size="sm" className="rounded-lg" onClick={onClose}>
          {tCommon('actions.close')}
        </Button>
      }
    >
      <p className="text-sm text-neutral-300">{message}</p>
    </Modal>
  );
}
