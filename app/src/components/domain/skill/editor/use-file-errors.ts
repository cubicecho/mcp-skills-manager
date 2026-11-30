import { ApiErrorCode } from '@mcp-skills/shared';
import { failedWith } from '@/lib/api';
import { useFetchSkill } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** What is said when the file list an action was taken on is no longer how things are. */
const STALE_MESSAGE =
  'Nothing was changed: someone else has changed this since the list was loaded. It shows what is there now.';

/**
 * Reports failed file actions. One refused because someone else changed what it acts on refreshes the list, so the
 * next try is made on what is there.
 *
 * @param skillName - The skill whose files are acted on.
 * @returns Called with what an action threw.
 */
export function useFileErrors(skillName: string): (error: unknown) => void {
  const toast = useToasts();
  const fetchSkill = useFetchSkill(skillName);
  return (error) => {
    if (failedWith(error, ApiErrorCode.StaleEdit) === false) {
      toast.apiError(error);
      return;
    }
    toast.error(STALE_MESSAGE);
    fetchSkill().catch(toast.apiError);
  };
}
