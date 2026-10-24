import { useActiveModule } from '../theme/moduleContext'
import DashboardPage from './DashboardPage'
import RestoHomePage from './resto/RestoHomePage'

/** `/dashboard` follows the ACTIVE MODULE (an explicit choice), not the business type: Restaurant gets the restaurant landing page, Retail the existing dashboard. */
export default function DashboardEntry() {
  const { effective } = useActiveModule()
  return effective === 'restaurant' ? <RestoHomePage /> : <DashboardPage />
}
