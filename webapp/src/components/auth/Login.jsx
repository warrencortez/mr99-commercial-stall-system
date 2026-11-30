import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/authSession';
import { FaEye, FaEyeSlash, FaLock, FaEnvelope, FaShieldAlt } from 'react-icons/fa';
import mr99Logo from '../../assets/mr99-logo.png';

const Login = () => {
    const [formData, setFormData] = useState({
        email: '',
        password: '',
    });
    const [loading, setLoading] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const { login } = useAuth();
    const navigate = useNavigate();

    const handleChange = (e) => {
        setFormData({ ...formData, [e.target.name]: e.target.value });
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setLoading(true);
        const result = await login(formData.email.trim(), formData.password);
        setLoading(false);
        if (result.success) navigate('/dashboard');
    };

    return (
        <div
            className="d-flex justify-content-center align-items-center min-vh-100 p-3"
            style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #312e81 100%)' }}
        >
            <div className="card border-0 shadow-2xl rounded-4 overflow-hidden" style={{ width: '100%', maxWidth: '440px', background: '#ffffff' }}>
                <div className="p-4 p-sm-5">
                    <div className="text-center mb-4">
                        <img src={mr99Logo} alt="" width="112" height="112" className="mr99-logo auth-logo mx-auto mb-3" />
                        <h3 className="fw-bold text-dark mb-1">MR99 Commercial Stall Leasing</h3>
                        <p className="text-muted small">Administrative Management Portal</p>
                    </div>

                    <form onSubmit={handleSubmit}>
                        <div className="mb-3">
                            <label htmlFor="admin-email" className="form-label small fw-semibold text-dark">Administrator Email</label>
                            <div className="input-group">
                                <span className="input-group-text bg-light border-end-0">
                                    <FaEnvelope className="text-muted" />
                                </span>
                                <input
                                    type="email"
                                    name="email"
                                    className="form-control border-start-0 bg-light"
                                    placeholder="Enter your administrator email"
                                    autoComplete="username"
                                    id="admin-email"
                                    value={formData.email}
                                    onChange={handleChange}
                                    required
                                />
                            </div>
                        </div>

                        <div className="mb-4">
                            <label htmlFor="admin-password" className="form-label small fw-semibold text-dark">Password</label>
                            <div className="input-group">
                                <span className="input-group-text bg-light border-end-0">
                                    <FaLock className="text-muted" />
                                </span>
                                <input
                                    type={showPassword ? 'text' : 'password'}
                                    name="password"
                                    autoComplete="current-password"
                                    id="admin-password"
                                    className="form-control border-start-0 border-end-0 bg-light"
                                    placeholder="••••••••"
                                    value={formData.password}
                                    onChange={handleChange}
                                    required
                                />
                                <button
                                    type="button"
                                    className="btn btn-light border border-start-0 d-inline-flex align-items-center justify-content-center px-3"
                                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                                    aria-controls="admin-password"
                                    onClick={() => setShowPassword(visible => !visible)}
                                >
                                    {showPassword ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
                                </button>
                            </div>
                        </div>

                        <button
                            type="submit"
                            className="btn btn-primary w-100 py-2.5 fw-semibold shadow-sm mb-3"
                            disabled={loading}
                        >
                            {loading ? (
                                <>
                                    <span className="spinner-border spinner-border-sm me-2" />
                                    Authenticating Administrator...
                                </>
                            ) : (
                                'Sign In to Admin Portal'
                            )}
                        </button>
                    </form>

                    <div className="p-3 bg-light rounded-3 border text-center text-muted small">
                        <div className="d-flex align-items-center justify-content-center gap-1 mb-1 text-primary fw-semibold">
                            <FaShieldAlt /> Enterprise Security Active
                        </div>
                        <div>Authorized facility management personnel only.</div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default Login;
