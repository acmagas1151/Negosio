import { RestoSetupLayout } from '../../components/resto/setup/RestoSetupLayout'
import { SetupChecklistPanel } from '../../components/resto/setup/SetupChecklistPanel'

export default function SetupOverviewPage() {
  return (
    <RestoSetupLayout title="Restaurant setup">
      {({ tenantId, branch }) => <SetupChecklistPanel tenantId={tenantId} branch={branch} />}
    </RestoSetupLayout>
  )
}
