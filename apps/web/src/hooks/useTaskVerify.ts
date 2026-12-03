import type { VerifyData } from '@ffbeacon/contract';
import { useState } from 'react';
import { toast } from 'sonner';
import { type ApiError, toApiError, verifyTask } from '../lib/api';

/** On-demand output verification; results are not polled. */
export function useTaskVerify(taskId: string): {
  verify: VerifyData | null;
  verifyError: ApiError | null;
  verifying: boolean;
  runVerify: () => Promise<void>;
} {
  const [verify, setVerify] = useState<VerifyData | null>(null);
  const [verifyError, setVerifyError] = useState<ApiError | null>(null);
  const [verifying, setVerifying] = useState(false);

  const runVerify = async (): Promise<void> => {
    if (verifying) {
      return;
    }
    setVerifying(true);
    setVerifyError(null);
    try {
      const result = await verifyTask(taskId);
      setVerify(result);
      const untested = result.checks.filter((check) => check.severity === 'not_applicable').length;
      toast.success(
        !result.passed
          ? '校验完成，有未通过项'
          : untested > 0
            ? `校验通过，${untested} 项未测`
            : '校验通过',
      );
    } catch (cause) {
      setVerifyError(toApiError(cause));
    } finally {
      setVerifying(false);
    }
  };

  return { verify, verifyError, verifying, runVerify };
}
