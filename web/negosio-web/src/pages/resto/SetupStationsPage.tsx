import { NamedListManager } from '../../components/resto/setup/NamedListManager'
import { RestoSetupLayout } from '../../components/resto/setup/RestoSetupLayout'
import { StationCreateFlow } from '../../components/resto/setup/StationCreateFlow'
import type { RestoStationDto } from '../../api/restoTypes'

export default function SetupStationsPage() {
  return (
    <RestoSetupLayout title="Restaurant setup">
      {({ tenantId, branch }) => (
        <NamedListManager
          key={branch.id}
          kind="station"
          tenantId={tenantId}
          branchId={branch.id}
          renderCreate={({ onClose, rows }) => (
            <StationCreateFlow tenantId={tenantId} branchId={branch.id} stations={rows as RestoStationDto[]} onClose={onClose} />
          )}
        />
      )}
    </RestoSetupLayout>
  )
}
