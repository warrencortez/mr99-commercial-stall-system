import { useCallback, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../context/authSession';
import { maintenanceAPI } from '../../api/endpoints';
import useRefreshableRequest from '../../hooks/useRefreshableRequest';
import { useSupport } from '../../context/supportContext';
import mr99Logo from '../../assets/mr99-logo.png';
import {
    FaHome,
    FaStore,
    FaUsers,
    FaFileAlt,
    FaCreditCard,
    FaWrench,
    FaBullhorn,
    FaChartBar,
    FaUserCog,
    FaSignOutAlt,
    FaComments
} from 'react-icons/fa';

const Sidebar = ({ isOpen, onClose }) => {
    const { logout, user, isAdmin } = useAuth();
    const { waitingCount, unreadCount } = useSupport();
    const [pendingMaintenance, setPendingMaintenance] = useState(0);

    useRefreshableRequest(useCallback(async signal => {
        try {
            const res = await maintenanceAPI.getStats(signal);
            if (!signal.aborted && res.data?.success && res.data.data?.pending !== undefined) {
                setPendingMaintenance(res.data.data.pending);
            }
        } catch {
            // The shared API client handles request errors.
        }
    }, []), { intervalMs: 60000, visibleOnly: true });

    const adminMenuItems = [
        { path: '/dashboard', icon: <FaHome />, label: 'Dashboard' },
        { path: '/stalls', icon: <FaStore />, label: 'Stalls & QR Codes' },
        { path: '/tenants', icon: <FaUsers />, label: 'Tenants Directory' },
        { path: '/conversations', icon: <FaComments />, label: 'Tenant Conversations', badge: waitingCount || unreadCount },
        { path: '/applications', icon: <FaFileAlt />, label: 'Stall Applications' },
        { path: '/payments', icon: <FaCreditCard />, label: 'Billing & Payments' },
        { path: '/maintenance', icon: <FaWrench />, label: 'Maintenance Hub', badge: pendingMaintenance },
        { path: '/announcements', icon: <FaBullhorn />, label: 'Announcements' },
        { path: '/reports', icon: <FaChartBar />, label: 'Reports & Analytics' },
        ...(isAdmin ? [{ path: '/users', icon: <FaUserCog />, label: 'User Accounts' }] : []),
    ];

    return (
        <aside className={`app-sidebar ${isOpen ? 'show-mobile' : ''}`}>
            <div className="sidebar-header">
                <img src={mr99Logo} alt="" width="44" height="44" className="mr99-logo" />
                <h6 className="mb-0 fw-bold text-white">MR99 Commercial Stall Leasing</h6>
                <small className="sidebar-subtitle text-white">Admin Operations</small>
            </div>

            <nav className="sidebar-nav">
                <div className="text-uppercase text-white px-3 mb-2" style={{ fontSize: '0.7rem', letterSpacing: '0.05em' }}>
                    Operations Menu
                </div>
                {adminMenuItems.map((item) => (
                    <NavLink
                        key={item.path}
                        to={item.path}
                        onClick={onClose}
                        className={({ isActive }) =>
                            `nav-link-custom ${isActive ? 'active' : ''}`
                        }
                    >
                        <span className="fs-5">{item.icon}</span>
                        <span>{item.label}</span>
                        {item.badge > 0 && (
                            <span className="badge bg-danger rounded-pill ms-auto px-2 py-1" style={{ fontSize: '0.7rem' }}>
                                {item.badge}
                            </span>
                        )}
                    </NavLink>
                ))}
            </nav>

            <div className="p-3 border-top border-secondary border-opacity-25">
                <div className="d-flex align-items-center justify-content-between p-2 rounded bg-dark bg-opacity-50">
                    <div className="d-flex align-items-center gap-2 overflow-hidden">
                        <div className="badge bg-primary text-capitalize">{user?.role || 'Admin'}</div>
                        <span className="text-white small text-truncate">{user?.name || 'Administrator'}</span>
                    </div>
                    <button
                        onClick={logout}
                        className="btn btn-sm btn-outline-danger p-1 rounded"
                        title="Sign Out"
                    >
                        <FaSignOutAlt />
                    </button>
                </div>
            </div>
        </aside>
    );
};

export default Sidebar;
