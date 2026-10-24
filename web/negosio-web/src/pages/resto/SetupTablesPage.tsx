import { NamedListManager } from '../../components/resto/setup/NamedListManager'
import { RestoSetupLayout } from '../../components/resto/setup/RestoSetupLayout'

export default function SetupTablesPage() {
  return (
    <RestoSetupLayout title="Restaurant setup">
      {({ tenantId, branch }) => <NamedListManager key={branch.id} kind="table" tenantId={tenantId} branchId={branch.id} />}
    </RestoSetupLayout>
  )
}
