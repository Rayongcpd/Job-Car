/**
 * ============================================================
 * CPD-RAYONG | Office Management System — Frontend JavaScript
 * ============================================================
 * Handles: API calls, Auth, CRUD, File uploads, UI navigation
 * ============================================================
 */

// ============================================================
// 🔧 CONFIGURATION — เปลี่ยน URL นี้เป็น Web App URL ของคุณ
// ============================================================
const API_URL = 'https://script.google.com/macros/s/AKfycbx-0oVcXcEc4_0EUPfxBg_aDVsZD9QIhW-J-G0cP9CpntkzRevq0pDcms5HdbMrdXns_w/exec';

// ============================================================
// 🏗️ APP STATE
// ============================================================
const AppState = {
    user: null,
    announcements: [],
    vehicleLogs: [],

    /** Load user from localStorage */
    loadUser() {
        const saved = localStorage.getItem('omsUser');
        if (saved) {
            this.user = JSON.parse(saved);
            return true;
        }
        return false;
    },

    /** Save user to localStorage */
    saveUser(userData) {
        this.user = userData;
        localStorage.setItem('omsUser', JSON.stringify(userData));
    },

    /** Clear user session */
    clearUser() {
        this.user = null;
        localStorage.removeItem('omsUser');
    },

    /** Check if user is Admin */
    isAdmin() {
        return this.user && (this.user.role === 'Admin' || this.user.role === 'Superadmin');
    },

    /** Check if user is Superadmin */
    isSuperAdmin() {
        return this.user && this.user.role === 'Superadmin';
    },

    /** Initialize App */
    async init() {
        // Initialize Connection & Reconnect Manager
        ConnectionManager.init();

        // Initialize Theme Module immediately to prevent flash of light theme
        ThemeModule.init();

        this.loadUser();

        // Load settings configuration
        await Settings.init();

        // Populate vehicle & driver select options
        VehicleLogs.populateCarAndDriverOptions();

        // Control sidebar settings menu visibility
        const settingsMenu = document.getElementById('settingsMenuLink');
        if (settingsMenu) {
            if (this.isAdmin()) {
                settingsMenu.classList.remove('d-none');
            } else {
                settingsMenu.classList.add('d-none');
            }
        }

        // Handle Return to Calendar Group Modal after closing vehicle form
        document.getElementById('vehFormModal').addEventListener('hidden.bs.modal', async () => {
            const copyResults = document.getElementById('vehCopySearchResults');
            if (copyResults) copyResults.style.display = 'none';
            const reqSug = document.getElementById('vehRequestorSuggestions');
            if (reqSug) reqSug.style.display = 'none';

            if (VehicleLogs.editFromCalendar) {
                VehicleLogs.editFromCalendar = false;
                
                // If there's an active load, wait for it to finish to display fresh data
                if (Calendar._lastLoadPromise) {
                    await Calendar._lastLoadPromise;
                }

                if (Calendar.lastOpenedGroup) {
                    // Small delay to ensure the DOM and Bootstrap state are ready for a new modal
                    setTimeout(() => {
                        if (Calendar.lastOpenedGroup.type === 'vehicleDay') {
                            Calendar.showDayVehicle(Calendar.lastOpenedGroup.dateStr);
                        } else {
                            Calendar.showGroup(Calendar.lastOpenedGroup.dateStr, Calendar.lastOpenedGroup.type);
                        }
                    }, 100);
                }
            }
        });

        // Toggle Cancel Reason visibility
        document.getElementById('vehStatus').addEventListener('change', (e) => {
            const group = document.getElementById('vehCancelReasonGroup');
            if (e.target.value === 'Cancelled') {
                group.style.display = 'block';
            } else {
                group.style.display = 'none';
            }
        });

        // Setup conflict check listeners (both vehicle and driver)
        ['vehDate', 'vehCarLicense', 'vehDriver', 'vehDepartureTime', 'vehReturnTime'].forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('change', () => VehicleLogs.checkConflicts());
                el.addEventListener('input', () => VehicleLogs.checkConflicts());
            }
        });

        // Setup inline requestor suggestions (Add mode only)
        const vehReqEl = document.getElementById('vehRequestor');
        if (vehReqEl) {
            vehReqEl.addEventListener('input', () => VehicleLogs.updateRequestorSuggestions());
            vehReqEl.addEventListener('focus', () => VehicleLogs.updateRequestorSuggestions());
        }

        // Close mobile drawer and quick copy dropdown on outside click or Escape key
        document.addEventListener('click', (e) => {
            const mobileNav = document.getElementById('mobileNav');
            if (mobileNav && mobileNav.classList.contains('show')) {
                if (
                    !mobileNav.contains(e.target) &&
                    !e.target.closest('.topbar-toggle') &&
                    !e.target.closest('#mobileMoreTabBtn') &&
                    !e.target.closest('.topbar-user')
                ) {
                    closeMobileNav();
                }
            }

            const copyWrap = document.getElementById('vehCopySearchWrap');
            const copyResults = document.getElementById('vehCopySearchResults');
            if (copyResults && copyResults.style.display !== 'none' && copyWrap && !copyWrap.contains(e.target)) {
                copyResults.style.display = 'none';
            }
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                closeMobileNav();
                const copyResults = document.getElementById('vehCopySearchResults');
                if (copyResults) copyResults.style.display = 'none';
                const reqSug = document.getElementById('vehRequestorSuggestions');
                if (reqSug) reqSug.style.display = 'none';
            }
        });

        // Initialize PWA & Mobile Native UX Gestures
        PWAManager.init();
        MobileNativeUX.init();

        showApp();
    }
};

// Initialize on load
document.addEventListener('DOMContentLoaded', () => AppState.init());

// ============================================================
// ⚙️ API RETRY CONFIGURATION & HELPERS
// ============================================================
const API_RETRY_CONFIG = {
    defaultMaxRetries: 4,       // Auto-retry up to 4 times for GET
    postMaxRetries: 2,          // Auto-retry up to 2 times for POST
    initialDelayMs: 1500,       // Initial retry delay: 1.5s
    backoffFactor: 1.5,         // Exponential backoff factor
    maxDelayMs: 6000,           // Maximum delay cap: 6s
    requestTimeoutMs: 25000     // 25s timeout per request
};

/** Wait promise */
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Check if text is HTML (GAS redirect / 404 error page) */
function isHtmlResponse(text) {
    if (!text || typeof text !== 'string') return false;
    const trimmed = text.trim().toLowerCase();
    return trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || trimmed.startsWith('<head') || trimmed.startsWith('<body');
}

// ============================================================
// 🔄 CONNECTION & RECONNECT MANAGER
// ============================================================
const ConnectionManager = {
    state: 'online', // 'online' | 'reconnecting' | 'failed' | 'offline'
    hasActiveError: false,
    activeRetries: new Set(),
    countdownTimer: null,
    countdownSeconds: 0,
    currentRetryCallback: null,

    init() {
        window.addEventListener('online', () => this.handleOnline());
        window.addEventListener('offline', () => this.handleOffline());
    },

    handleOffline() {
        this.state = 'offline';
        this.hasActiveError = true;
        this.clearCountdown();
        this.showBanner({
            type: 'error',
            icon: 'wifi-off',
            message: 'อุปกรณ์ของคุณออฟไลน์ กรุณาตรวจสอบสัญญาณอินเทอร์เน็ต',
            showRetry: true,
            retryText: 'ลองเชื่อมต่อใหม่'
        });
    },

    handleOnline() {
        this.showBanner({
            type: 'info',
            message: 'ตรวจพบสัญญาณอินเทอร์เน็ตแล้ว กำลังเชื่อมต่อระบบ...',
            showSpinner: true
        });
        setTimeout(() => {
            this.manualRetry();
        }, 800);
    },

    /**
     * Notify that a request is currently being retried
     */
    setReconnecting(reqId, attempt, maxRetries, action = '') {
        this.state = 'reconnecting';
        this.hasActiveError = true;
        if (reqId) this.activeRetries.add(reqId);

        const thaiActionNames = {
            getAnnouncements: 'การปฏิบัติงาน',
            getVehicleLogs: 'การขอใช้รถ',
            getSettings: 'การตั้งค่า',
            login: 'เข้าสู่ระบบ',
            getLogs: 'บันทึกระบบ',
            getUsers: 'ข้อมูลผู้ใช้'
        };
        const actionDisplay = thaiActionNames[action] ? ` (${thaiActionNames[action]})` : '';

        this.showBanner({
            type: 'warning',
            showSpinner: true,
            message: `กำลังพยายามเชื่อมต่อเซิร์ฟเวอร์ใหม่${actionDisplay}... (ครั้งที่ ${attempt}/${maxRetries})`,
            showRetry: false
        });
    },

    /**
     * Notify that connection / request succeeded
     */
    setSuccess(reqId = null, message = 'เชื่อมต่อเซิร์ฟเวอร์สำเร็จแล้ว') {
        if (reqId) {
            this.activeRetries.delete(reqId);
        } else {
            this.activeRetries.clear();
        }

        // If other requests are still actively retrying in parallel, keep banner open
        if (this.activeRetries.size > 0) return;

        this.state = 'online';
        this.hasActiveError = false;
        this.clearCountdown();

        this.showBanner({
            type: 'success',
            icon: 'check-circle',
            message: message,
            showRetry: false
        });

        setTimeout(() => {
            if (this.state === 'online' && this.activeRetries.size === 0) {
                this.hideBanner();
            }
        }, 1500);
    },

    /**
     * All retries for a request failed
     */
    setFailed(reqId = null, message = 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้', retryCallback = null) {
        if (reqId) {
            this.activeRetries.delete(reqId);
        }
        this.state = 'failed';
        this.hasActiveError = true;
        if (retryCallback) {
            this.currentRetryCallback = retryCallback;
        }

        this.showBanner({
            type: 'error',
            icon: 'wifi-off',
            message: message,
            showRetry: true,
            retryText: 'ลองใหม่อีกครั้ง'
        });

        this.startAutoRetryCountdown(15);
    },

    startAutoRetryCountdown(seconds = 15) {
        this.clearCountdown();
        this.countdownSeconds = seconds;
        this.updateCountdownDisplay();

        this.countdownTimer = setInterval(() => {
            this.countdownSeconds--;
            if (this.countdownSeconds <= 0) {
                this.clearCountdown();
                this.manualRetry();
            } else {
                this.updateCountdownDisplay();
            }
        }, 1000);
    },

    updateCountdownDisplay() {
        const countdownEl = document.getElementById('connectionCountdown');
        if (countdownEl) {
            countdownEl.textContent = `(ลองใหม่อัตโนมัติใน ${this.countdownSeconds}s)`;
            countdownEl.style.display = 'inline';
        }
    },

    clearCountdown() {
        if (this.countdownTimer) {
            clearInterval(this.countdownTimer);
            this.countdownTimer = null;
        }
        const countdownEl = document.getElementById('connectionCountdown');
        if (countdownEl) {
            countdownEl.style.display = 'none';
            countdownEl.textContent = '';
        }
    },

    /**
     * User clicks "ลองใหม่อีกครั้ง" or auto-countdown triggers
     */
    async manualRetry() {
        this.clearCountdown();
        this.showBanner({
            type: 'info',
            showSpinner: true,
            message: 'กำลังเชื่อมต่อใหม่...',
            showRetry: false
        });

        try {
            if (typeof this.currentRetryCallback === 'function') {
                await this.currentRetryCallback();
            } else {
                await refreshCurrentView();
            }
            this.setSuccess('เชื่อมต่อและอัปเดตข้อมูลสำเร็จแล้ว');
        } catch (err) {
            console.error('Manual retry failed:', err);
            this.setFailed('การเชื่อมต่อยังไม่สำเร็จ', this.currentRetryCallback);
        }
    },

    showBanner({ type = 'info', icon = null, message = '', showSpinner = false, showRetry = false, retryText = 'ลองใหม่' }) {
        const banner = document.getElementById('connectionBanner');
        if (!banner) return;

        banner.className = `connection-banner banner-${type}`;
        banner.style.display = 'block';

        const msgEl = document.getElementById('connectionMessage');
        if (msgEl) msgEl.textContent = message;

        const spinner = document.getElementById('connectionSpinner');
        if (spinner) spinner.style.display = showSpinner ? 'inline-block' : 'none';

        const iconEl = document.getElementById('connectionIcon');
        if (iconEl) {
            if (icon && !showSpinner) {
                iconEl.setAttribute('data-lucide', icon);
                iconEl.style.display = 'inline-block';
            } else {
                iconEl.style.display = 'none';
            }
        }

        const retryBtn = document.getElementById('connectionRetryBtn');
        if (retryBtn) {
            retryBtn.style.display = showRetry ? 'inline-flex' : 'none';
            const btnSpan = retryBtn.querySelector('span');
            if (btnSpan) btnSpan.textContent = retryText;
        }

        if (window.lucide) lucide.createIcons();
    },

    hideBanner() {
        const banner = document.getElementById('connectionBanner');
        if (!banner) return;
        banner.style.opacity = '0';
        banner.style.transform = 'translate(-50%, -10px)';
        setTimeout(() => {
            banner.style.display = 'none';
            banner.style.opacity = '';
            banner.style.transform = '';
        }, 300);
    }
};

// ============================================================
// 📡 API SERVICE (WITH AUTO-RETRY & RECONNECT)
// ============================================================
const API = {
    /**
     * GET request to GAS Web App with Automatic Reconnect / Retry
     * @param {Object} params - Query parameters
     * @param {Object} [options] - Custom options ({ maxRetries, silent })
     * @returns {Promise<Object>}
     */
    async get(params, options = {}) {
        const query = new URLSearchParams(params).toString();
        const maxRetries = options.maxRetries ?? API_RETRY_CONFIG.defaultMaxRetries;
        const action = params.action || 'get';
        const reqId = `${action}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
        let lastError = null;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            const isRetry = attempt > 1;
            // Cache buster on retry to prevent stale 404 / 302 redirects from Google CDN
            const cacheBuster = isRetry ? `&_retry=${attempt}&_t=${Date.now()}` : '';
            const url = `${API_URL}?${query}${cacheBuster}`;

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), API_RETRY_CONFIG.requestTimeoutMs);

            try {
                if (isRetry && !options.silent) {
                    ConnectionManager.setReconnecting(reqId, attempt, maxRetries, action);
                }

                const res = await fetch(url, { signal: controller.signal });
                clearTimeout(timeoutId);

                // Google Apps Script redirect glitch might return HTTP 404, 500, 502, 503
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}: ${res.statusText || 'Error'}`);
                }

                const text = await res.text();
                if (isHtmlResponse(text)) {
                    throw new Error('Google Apps Script returned HTML error instead of JSON');
                }

                let data;
                try {
                    data = JSON.parse(text);
                } catch (parseErr) {
                    throw new Error(`Invalid JSON received: ${parseErr.message}`);
                }

                // If this or another request was retrying, mark finished and show success
                if (!options.silent) {
                    ConnectionManager.setSuccess(reqId, 'เชื่อมต่อเซิร์ฟเวอร์สำเร็จแล้ว');
                } else {
                    ConnectionManager.activeRetries.delete(reqId);
                }

                return data;
            } catch (err) {
                clearTimeout(timeoutId);
                lastError = err;
                console.warn(`[API.get] Attempt ${attempt}/${maxRetries} failed for action "${action}":`, err.message);

                if (attempt < maxRetries) {
                    const waitTime = Math.min(
                        API_RETRY_CONFIG.maxDelayMs,
                        API_RETRY_CONFIG.initialDelayMs * Math.pow(API_RETRY_CONFIG.backoffFactor, attempt - 1)
                    ) + Math.floor(Math.random() * 300);

                    if (!options.silent) {
                        ConnectionManager.setReconnecting(reqId, attempt + 1, maxRetries, action);
                    }
                    await delay(waitTime);
                }
            }
        }

        // Exhausted all retries
        console.error(`[API.get] All ${maxRetries} attempts failed for action "${action}":`, lastError);
        if (!options.silent) {
            ConnectionManager.setFailed(reqId, `ไม่สามารถโหลดข้อมูล (${action}) ได้ กรุณาตรวจสอบการเชื่อมต่อ`, () => refreshCurrentView());
        }

        return {
            success: false,
            error: 'ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ได้',
            details: lastError?.message
        };
    },

    /**
     * POST request to GAS Web App with Safe Error Handling & Auto-Retry
     * @param {Object} body - JSON body
     * @param {Object} [options] - Custom options
     * @returns {Promise<Object>}
     */
    async post(body, options = {}) {
        if (AppState.user) {
            body.username = AppState.user.username;
            body.password = AppState.user.password;
        }

        const maxRetries = options.maxRetries ?? API_RETRY_CONFIG.postMaxRetries;
        const action = body.action || 'post';
        const reqId = `${action}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
        let lastError = null;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            const isRetry = attempt > 1;
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), API_RETRY_CONFIG.requestTimeoutMs);

            try {
                if (isRetry && !options.silent) {
                    ConnectionManager.setReconnecting(reqId, attempt, maxRetries, action);
                }

                // NOTE: GAS Web App ไม่ support preflight CORS (OPTIONS request)
                // ห้ามตั้ง headers ใดๆ เพื่อให้เป็น "simple request" ที่ไม่ trigger preflight
                const res = await fetch(API_URL, {
                    method: 'POST',
                    body: JSON.stringify(body),
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}: ${res.statusText || 'Error'}`);
                }

                const text = await res.text();
                if (isHtmlResponse(text)) {
                    throw new Error('Google Apps Script returned HTML error instead of JSON');
                }

                let data;
                try {
                    data = JSON.parse(text);
                } catch (parseErr) {
                    throw new Error(`Invalid JSON received: ${parseErr.message}`);
                }

                if (!options.silent) {
                    ConnectionManager.setSuccess(reqId, 'ทำรายการสำเร็จแล้ว');
                } else {
                    ConnectionManager.activeRetries.delete(reqId);
                }

                return data;
            } catch (err) {
                clearTimeout(timeoutId);
                lastError = err;
                console.warn(`[API.post] Attempt ${attempt}/${maxRetries} failed for action "${action}":`, err.message);

                if (attempt < maxRetries) {
                    const waitTime = 2000 + Math.floor(Math.random() * 400);
                    if (!options.silent) {
                        ConnectionManager.setReconnecting(reqId, attempt + 1, maxRetries, action);
                    }
                    await delay(waitTime);
                }
            }
        }

        console.error(`[API.post] All ${maxRetries} attempts failed for action "${action}":`, lastError);
        if (!options.silent) {
            ConnectionManager.setFailed(reqId, `ไม่สามารถส่งข้อมูล (${action}) ได้`, null);
        }

        return {
            success: false,
            error: 'ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ได้ กรุณาลองใหม่อีกครั้ง',
            details: lastError?.message
        };
    }
};

// ============================================================
// 🔐 AUTH MODULE
// ============================================================
const Auth = {
    /** Show Login Modal */
    showLoginModal() {
        // Reset form
        document.getElementById('loginUsername').value = '';
        document.getElementById('loginPassword').value = '';
        bootstrap.Modal.getOrCreateInstance(document.getElementById('loginModal')).show();
    },

    /** Handle login/logout click */
    checkAuthAction() {
        if (AppState.user) {
            this.logout();
        } else {
            this.showLoginModal();
        }
    },

    /** Handle login form submission */
    async login() {
        const username = document.getElementById('loginUsername').value.trim();
        const password = document.getElementById('loginPassword').value.trim();

        if (!username || !password) {
            showToast('กรุณากรอก Username และ Password', 'error');
            return;
        }

        const loginBtn = document.getElementById('loginBtn');
        loginBtn.disabled = true;
        loginBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังตรวจสอบ...';

        const result = await API.get({ action: 'login', username, password });

        if (result.success) {
            // Save password for subsequent admin API calls
            result.password = password;
            AppState.saveUser(result);
            showToast(`ยินดีต้อนรับ, ${result.name}!`, 'success');

            // Hide modal
            const modalEl = document.getElementById('loginModal');
            const modalInstance = bootstrap.Modal.getInstance(modalEl);
            if (modalInstance) modalInstance.hide();

            showApp();
        } else {
            showToast(result.error || 'เข้าสู่ระบบไม่สำเร็จ', 'error');
        }

        loginBtn.disabled = false;
        loginBtn.innerHTML = '<i data-lucide="log-in" style="width:18px;height:18px;" class="me-2"></i>เข้าสู่ระบบ';
    },

    /** Handle logout */
    logout() {
        if (!confirm('ยืนยันการออกจากระบบ?')) return;
        AppState.clearUser();
        showApp(); // Refresh as guest

        // Hide settings menu
        const settingsMenu = document.getElementById('settingsMenuLink');
        if (settingsMenu) settingsMenu.classList.add('d-none');

        showToast('ออกจากระบบแล้ว', 'info');
    }
};

// ============================================================
// ⚙️ SETTINGS MODULE
// ============================================================
const Settings = {
    data: {},

    /** Default independent lists of vehicles and drivers */
    DEFAULT_VEHICLES_LIST: [
        'ขม 8601 รย',
        'ขต 9095 รย',
        'กว 1045 รย',
        'นค 2286 รย (รถตู้)'
    ],

    DEFAULT_DRIVERS_LIST: [
        'อธิกร (ต้อย) 0897535598',
        'สังเวียน (ปัน) 0958480428',
        'สมเกียรติ (เงาะ) 0813935098',
        'ชัยมงคล (มงคล) 0652727512'
    ],

    /** Get list of vehicle license plates (with backward compatibility for legacy driverVehicles) */
    getVehicles() {
        if (this.data && this.data.vehicles !== undefined && this.data.vehicles !== '') {
            try {
                const parsed = typeof this.data.vehicles === 'string'
                    ? JSON.parse(this.data.vehicles)
                    : this.data.vehicles;
                if (Array.isArray(parsed)) {
                    const cleaned = [...new Set(parsed.map(v => String(v || '').trim()).filter(Boolean))];
                    if (cleaned.length > 0) return cleaned;
                }
            } catch (e) {
                console.warn('Failed to parse vehicles setting:', e);
            }
        }
        // Fallback: migrate from legacy paired driverVehicles setting if present
        if (this.data && this.data.driverVehicles) {
            try {
                const parsed = typeof this.data.driverVehicles === 'string'
                    ? JSON.parse(this.data.driverVehicles)
                    : this.data.driverVehicles;
                if (Array.isArray(parsed) && parsed.length > 0) {
                    const legacyCars = [...new Set(parsed.map(item => String(item.carLicense || '').trim()).filter(Boolean))];
                    if (legacyCars.length > 0) return legacyCars;
                }
            } catch (e) {
                console.warn('Failed to parse legacy driverVehicles setting for vehicles:', e);
            }
        }
        return [...this.DEFAULT_VEHICLES_LIST];
    },

    /** Get list of drivers (with backward compatibility for legacy driverVehicles) */
    getDrivers() {
        if (this.data && this.data.drivers !== undefined && this.data.drivers !== '') {
            try {
                const parsed = typeof this.data.drivers === 'string'
                    ? JSON.parse(this.data.drivers)
                    : this.data.drivers;
                if (Array.isArray(parsed)) {
                    return [...new Set(parsed.map(d => String(d || '').trim()).filter(Boolean))];
                }
            } catch (e) {
                console.warn('Failed to parse drivers setting:', e);
            }
        }
        // Fallback: migrate from legacy paired driverVehicles setting if present
        if (this.data && this.data.driverVehicles) {
            try {
                const parsed = typeof this.data.driverVehicles === 'string'
                    ? JSON.parse(this.data.driverVehicles)
                    : this.data.driverVehicles;
                if (Array.isArray(parsed) && parsed.length > 0) {
                    const legacyDrivers = [...new Set(parsed.map(item => String(item.driver || '').trim()).filter(Boolean))];
                    if (legacyDrivers.length > 0) return legacyDrivers;
                }
            } catch (e) {
                console.warn('Failed to parse legacy driverVehicles setting for drivers:', e);
            }
        }
        return [...this.DEFAULT_DRIVERS_LIST];
    },

    /**
     * Color presets: 10+default for Announcements, 10+default for Vehicles (22 total).
     * Apply with applyPreset('ann', i) or applyPreset('veh', i).
     */
    PRESETS: {
        ann: [
            {
                name: '\u2b50 \u0e04\u0e48\u0e32\u0e40\u0e23\u0e34\u0e48\u0e21\u0e15\u0e49\u0e19',
                colorAnn: '#6c63ff', colorAnnTime: '#596275', colorAnnLocation: '#596275',
                colorAnnCoop: '#596275', colorAnnGroup: '#596275', colorAnnDetail: '#596275'
            },
            {
                name: '\ud83c\udf0a Ocean Breeze',
                colorAnn: '#4361ee', colorAnnTime: '#0096c7', colorAnnLocation: '#0077b6',
                colorAnnCoop: '#023e8a', colorAnnGroup: '#48cae4', colorAnnDetail: '#90e0ef'
            },
            {
                name: '\ud83c\udf38 Cherry Blossom',
                colorAnn: '#e63946', colorAnnTime: '#f72585', colorAnnLocation: '#b5179e',
                colorAnnCoop: '#7209b7', colorAnnGroup: '#e91e63', colorAnnDetail: '#9c27b0'
            },
            {
                name: '\ud83c\udf3f Emerald Forest',
                colorAnn: '#2d6a4f', colorAnnTime: '#40916c', colorAnnLocation: '#52b788',
                colorAnnCoop: '#74c69d', colorAnnGroup: '#95d5b2', colorAnnDetail: '#1b4332'
            },
            {
                name: '\ud83c\udf05 Sunset Gold',
                colorAnn: '#e76f51', colorAnnTime: '#f4a261', colorAnnLocation: '#e9c46a',
                colorAnnCoop: '#264653', colorAnnGroup: '#2a9d8f', colorAnnDetail: '#e9c46a'
            },
            {
                name: '\ud83c\udf19 Midnight Chic',
                colorAnn: '#3d405b', colorAnnTime: '#81b29a', colorAnnLocation: '#f2cc8f',
                colorAnnCoop: '#f4f1de', colorAnnGroup: '#e07a5f', colorAnnDetail: '#81b29a'
            },
            {
                name: '\ud83d\udc8e Royal Purple',
                colorAnn: '#6a0dad', colorAnnTime: '#9b59b6', colorAnnLocation: '#8e44ad',
                colorAnnCoop: '#d7bde2', colorAnnGroup: '#a569bd', colorAnnDetail: '#c39bd3'
            },
            {
                name: '\ud83c\udf8a Coral Dawn',
                colorAnn: '#ff6b6b', colorAnnTime: '#ee5a24', colorAnnLocation: '#f79f1f',
                colorAnnCoop: '#ffc312', colorAnnGroup: '#c0392b', colorAnnDetail: '#ff9ff3'
            },
            {
                name: '\ud83c\udf0c Deep Universe',
                colorAnn: '#0c0032', colorAnnTime: '#190061', colorAnnLocation: '#240090',
                colorAnnCoop: '#3500d3', colorAnnGroup: '#282828', colorAnnDetail: '#3500d3'
            },
            {
                name: '\ud83e\udded Desert Dusk',
                colorAnn: '#b5451b', colorAnnTime: '#e7835a', colorAnnLocation: '#ebb28e',
                colorAnnCoop: '#8c5523', colorAnnGroup: '#c87941', colorAnnDetail: '#f9dbc0'
            },
            {
                name: '\ud83e\udd84 Pastel Dream',
                colorAnn: '#c77dff', colorAnnTime: '#a29bfe', colorAnnLocation: '#74b9ff',
                colorAnnCoop: '#81ecec', colorAnnGroup: '#fd79a8', colorAnnDetail: '#fdcb6e'
            }
        ],
        veh: [
            {
                name: '\u2b50 \u0e04\u0e48\u0e32\u0e40\u0e23\u0e34\u0e48\u0e21\u0e15\u0e49\u0e19',
                colorVeh: '#ff6b9d', colorVehRequestor: '#596275', colorVehDeparture: '#596275',
                colorVehReturn: '#596275', colorVehDestination: '#596275', colorVehPurpose: '#596275'
            },
            {
                name: '\ud83d\udd25 Fire Drive',
                colorVeh: '#ff6b9d', colorVehRequestor: '#ff4d6d', colorVehDeparture: '#c9184a',
                colorVehReturn: '#ff758c', colorVehDestination: '#ff8fab', colorVehPurpose: '#ffb3c1'
            },
            {
                name: '\ud83c\udf0a Cool Teal',
                colorVeh: '#14b8a6', colorVehRequestor: '#0d9488', colorVehDeparture: '#0f766e',
                colorVehReturn: '#134e4a', colorVehDestination: '#99f6e4', colorVehPurpose: '#5eead4'
            },
            {
                name: '\u26a1 Electric Purple',
                colorVeh: '#7c3aed', colorVehRequestor: '#6d28d9', colorVehDeparture: '#5b21b6',
                colorVehReturn: '#a855f7', colorVehDestination: '#c084fc', colorVehPurpose: '#e879f9'
            },
            {
                name: '\ud83c\udf4a Citrus Pop',
                colorVeh: '#f97316', colorVehRequestor: '#ea580c', colorVehDeparture: '#c2410c',
                colorVehReturn: '#fb923c', colorVehDestination: '#fed7aa', colorVehPurpose: '#fbbf24'
            },
            {
                name: '\ud83c\udf3f Mint Fresh',
                colorVeh: '#10b981', colorVehRequestor: '#059669', colorVehDeparture: '#047857',
                colorVehReturn: '#065f46', colorVehDestination: '#6ee7b7', colorVehPurpose: '#a7f3d0'
            },
            {
                name: '\ud83c\udf39 Rose Gold',
                colorVeh: '#c9446e', colorVehRequestor: '#e8749a', colorVehDeparture: '#d4a5a5',
                colorVehReturn: '#b5446e', colorVehDestination: '#f4c2c2', colorVehPurpose: '#e8acd0'
            },
            {
                name: '\ud83c\udf29\ufe0f Storm Grey',
                colorVeh: '#636e72', colorVehRequestor: '#2d3436', colorVehDeparture: '#74b9ff',
                colorVehReturn: '#b2bec3', colorVehDestination: '#dfe6e9', colorVehPurpose: '#81ecec'
            },
            {
                name: '\ud83d\udccd Crimson Tide',
                colorVeh: '#8b0000', colorVehRequestor: '#dc143c', colorVehDeparture: '#ff6347',
                colorVehReturn: '#b22222', colorVehDestination: '#cd5c5c', colorVehPurpose: '#f08080'
            },
            {
                name: '\ud83d\udcda Sapphire Blue',
                colorVeh: '#1a5276', colorVehRequestor: '#1f618d', colorVehDeparture: '#2e86c1',
                colorVehReturn: '#3498db', colorVehDestination: '#85c1e9', colorVehPurpose: '#aed6f1'
            },
            {
                name: '\ud83c\udf5c Neon Lime',
                colorVeh: '#39d353', colorVehRequestor: '#00b300', colorVehDeparture: '#009900',
                colorVehReturn: '#7fff00', colorVehDestination: '#adff2f', colorVehPurpose: '#ccff66'
            }
        ]
    },

    /**
     * Apply a preset palette to the color pickers for a given section.
     * @param {'ann'|'veh'} section - which section's presets to apply
     * @param {number} index - index of the preset in the section's array
     */
    applyPreset(section, index) {
        const preset = this.PRESETS[section][index];
        if (!preset) return;

        // Highlight active swatch in this section only
        document.querySelectorAll(`.preset-swatch-${section}`).forEach((el, i) => {
            el.classList.toggle('active', i === index);
        });

        // Map preset keys to input element IDs
        const idMap = {
            colorAnn: 'settingColorAnn',
            colorAnnTime: 'settingColorAnnTime',
            colorAnnLocation: 'settingColorAnnLocation',
            colorAnnCoop: 'settingColorAnnCoop',
            colorAnnGroup: 'settingColorAnnGroup',
            colorAnnDetail: 'settingColorAnnDetail',
            colorVeh: 'settingColorVeh',
            colorVehRequestor: 'settingColorVehRequestor',
            colorVehDeparture: 'settingColorVehDeparture',
            colorVehReturn: 'settingColorVehReturn',
            colorVehDestination: 'settingColorVehDestination',
            colorVehPurpose: 'settingColorVehPurpose'
        };

        Object.entries(preset).forEach(([key, value]) => {
            if (key === 'name') return;
            const el = document.getElementById(idMap[key]);
            if (el) el.value = value;
        });
    },

    /** Initialize by loading and applying settings */
    async init() {
        await this.load();
        this.applyToCSS();
    },

    /** Fetch settings from API */
    async load() {
        const result = await API.get({ action: 'getSettings' });
        if (result.success && result.data) {
            this.data = result.data;
        }
    },

    /** Apply loaded settings to CSS :root variables */
    applyToCSS() {
        const root = document.documentElement;
        if (this.data.calendarMinWidth) {
            // Default to % if numeric only (e.g. they type 100 instead of 100%)
            let widthVal = this.data.calendarMinWidth;
            if (!isNaN(widthVal) && widthVal !== '') {
                widthVal += '%';
            }
            root.style.setProperty('--calendar-min-width', widthVal);
            console.log("Applied min-width:", widthVal);
        }
        if (this.data.calendarCellMinHeight) {
            // Check if string ends with px or %, if not add px
            const heightVal = isNaN(this.data.calendarCellMinHeight) ? this.data.calendarCellMinHeight : this.data.calendarCellMinHeight + 'px';
            root.style.setProperty('--calendar-cell-min-height', heightVal);
            console.log("Applied height:", heightVal);
        }
        if (this.data.calendarFontSize) {
            const fontVal = isNaN(this.data.calendarFontSize) ? this.data.calendarFontSize : this.data.calendarFontSize + 'px';
            root.style.setProperty('--calendar-font-size', fontVal);
            console.log("Applied font size:", fontVal);
        }
        if (this.data.colorAnn) {
            root.style.setProperty('--color-announcement', this.data.colorAnn);
            console.log("Applied color announcement:", this.data.colorAnn);
        }
        if (this.data.colorVeh) {
            root.style.setProperty('--color-vehicle', this.data.colorVeh);
            console.log("Applied color vehicle:", this.data.colorVeh);
        }
        const applyTextColorVar = (prop, val) => {
            if (val && String(val).toLowerCase() !== '#596275') {
                root.style.setProperty(prop, val);
            } else {
                root.style.removeProperty(prop);
            }
        };

        applyTextColorVar('--color-ann-time', this.data.colorAnnTime);
        applyTextColorVar('--color-ann-location', this.data.colorAnnLocation);
        applyTextColorVar('--color-ann-coop', this.data.colorAnnCoop);
        applyTextColorVar('--color-ann-group', this.data.colorAnnGroup);
        applyTextColorVar('--color-ann-detail', this.data.colorAnnDetail);

        applyTextColorVar('--color-veh-requestor', this.data.colorVehRequestor);
        applyTextColorVar('--color-veh-departure', this.data.colorVehDeparture);
        applyTextColorVar('--color-veh-return', this.data.colorVehReturn);
        applyTextColorVar('--color-veh-destination', this.data.colorVehDestination);
        applyTextColorVar('--color-veh-purpose', this.data.colorVehPurpose);
    },

    /** Show settings modal and populate current values */
    showModal() {
        if (!AppState.isAdmin()) return;

        // If not superadmin, route directly to driver & vehicle management modal
        if (!AppState.isSuperAdmin()) {
            DriverVehicleSettings.showModal();
            return;
        }

        document.getElementById('settingCalendarWidth').value = this.data.calendarMinWidth || '100%';
        document.getElementById('settingCellHeight').value = this.data.calendarCellMinHeight || '100';
        document.getElementById('settingFontSize').value = this.data.calendarFontSize || '11';

        // Set colors, fallback to defaults if not set
        document.getElementById('settingColorAnn').value = this.data.colorAnn || '#6c63ff';
        document.getElementById('settingColorVeh').value = this.data.colorVeh || '#ff6b9d';
        document.getElementById('settingColorAnnTime').value = this.data.colorAnnTime || '#596275';
        document.getElementById('settingColorAnnLocation').value = this.data.colorAnnLocation || '#596275';
        document.getElementById('settingColorAnnCoop').value = this.data.colorAnnCoop || '#596275';
        document.getElementById('settingColorAnnGroup').value = this.data.colorAnnGroup || '#596275';
        document.getElementById('settingColorAnnDetail').value = this.data.colorAnnDetail || '#596275';

        document.getElementById('settingColorVehRequestor').value = this.data.colorVehRequestor || '#596275';
        document.getElementById('settingColorVehDeparture').value = this.data.colorVehDeparture || '#596275';
        document.getElementById('settingColorVehReturn').value = this.data.colorVehReturn || '#596275';
        document.getElementById('settingColorVehDestination').value = this.data.colorVehDestination || '#596275';
        document.getElementById('settingColorVehPurpose').value = this.data.colorVehPurpose || '#596275';

        bootstrap.Modal.getOrCreateInstance(document.getElementById('settingsModal')).show();
    },

    /** Save settings to API and apply immediately */
    async save() {
        if (!AppState.isAdmin()) return;

        const calendarMinWidth = document.getElementById('settingCalendarWidth').value.trim();
        const calendarCellMinHeight = document.getElementById('settingCellHeight').value.trim();
        const calendarFontSize = document.getElementById('settingFontSize').value.trim();
        const colorAnn = document.getElementById('settingColorAnn').value;
        const colorVeh = document.getElementById('settingColorVeh').value;
        // Provide defaults if empty
        const settings = {
            calendarMinWidth: calendarMinWidth || '100%',
            calendarCellMinHeight: calendarCellMinHeight || '100',
            calendarFontSize: calendarFontSize || '11',
            colorAnn: colorAnn || '#6c63ff',
            colorVeh: colorVeh || '#ff6b9d',
            colorAnnTime: document.getElementById('settingColorAnnTime').value || '#596275',
            colorAnnLocation: document.getElementById('settingColorAnnLocation').value || '#596275',
            colorAnnCoop: document.getElementById('settingColorAnnCoop').value || '#596275',
            colorAnnGroup: document.getElementById('settingColorAnnGroup').value || '#596275',
            colorAnnDetail: document.getElementById('settingColorAnnDetail').value || '#596275',
            colorVehRequestor: document.getElementById('settingColorVehRequestor').value || '#596275',
            colorVehDeparture: document.getElementById('settingColorVehDeparture').value || '#596275',
            colorVehReturn: document.getElementById('settingColorVehReturn').value || '#596275',
            colorVehDestination: document.getElementById('settingColorVehDestination').value || '#596275',
            colorVehPurpose: document.getElementById('settingColorVehPurpose').value || '#596275'
        };

        const btn = document.getElementById('btnSaveSettings');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังบันทึก...';

        const result = await API.post({
            action: 'updateSettings',
            username: AppState.user ? AppState.user.username : '',
            password: AppState.user ? AppState.user.password : '',
            settings: settings
        });

        if (result.success) {
            showToast(result.message, 'success');
            // Update local data and apply without overwriting other keys
            Object.assign(this.data, settings);
            this.applyToCSS();

            bootstrap.Modal.getInstance(document.getElementById('settingsModal')).hide();
        } else {
            showToast(result.error || 'บันทึกไม่สำเร็จ', 'error');
        }

        btn.disabled = false;
        btn.innerHTML = '<i data-lucide="save" style="width:16px;height:16px;" class="me-2"></i>บันทึกการตั้งค่า';
    }
};

// ============================================================
// 🚗 DRIVER & VEHICLE SETTINGS MODULE (INDEPENDENT LISTS)
// ============================================================
const DriverVehicleSettings = {
    vehicles: [],
    drivers: [],

    showModal() {
        if (!AppState.isAdmin()) {
            showToast('ไม่มีสิทธิ์ดำเนินการ (ต้องเป็นแอดมิน)', 'warning');
            return;
        }

        // Load independent lists from settings
        this.vehicles = [...Settings.getVehicles()];
        this.drivers = [...Settings.getDrivers()];
        this.renderLists();

        // Hide settings modal if currently open
        const settingsModalEl = document.getElementById('settingsModal');
        if (settingsModalEl) {
            const smInstance = bootstrap.Modal.getInstance(settingsModalEl);
            if (smInstance) smInstance.hide();
        }

        const modalEl = document.getElementById('driverVehicleModal');
        const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
        modal.show();

        setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 50);
    },

    renderLists() {
        const vehTbody = document.getElementById('vehicleManageTableBody');
        const drvTbody = document.getElementById('driverManageTableBody');
        const vehBadge = document.getElementById('vehicleCountBadge');
        const drvBadge = document.getElementById('driverCountBadge');

        if (vehBadge) vehBadge.textContent = `${this.vehicles.length} คัน`;
        if (drvBadge) drvBadge.textContent = `${this.drivers.length} คน`;

        if (vehTbody) {
            if (this.vehicles.length === 0) {
                vehTbody.innerHTML = `<tr><td colspan="3" class="text-center text-muted py-3 small">ยังไม่มีรายการรถ กดปุ่ม "+ เพิ่มรถ" เพื่อเริ่มต้น</td></tr>`;
            } else {
                vehTbody.innerHTML = this.vehicles.map((plate, idx) => `
                    <tr data-veh-index="${idx}">
                        <td class="text-center text-muted fw-bold small">${idx + 1}</td>
                        <td>
                            <input type="text" class="form-control form-control-sm vehicle-license-input"
                                value="${escapeHtml(plate || '')}"
                                placeholder="เช่น ขม 8601 รย หรือ นค 2286 รย (รถตู้)"
                                onchange="DriverVehicleSettings.updateVehicle(${idx}, this.value)">
                        </td>
                        <td class="text-center">
                            <button type="button" class="btn btn-outline-danger btn-sm p-1"
                                onclick="DriverVehicleSettings.removeVehicle(${idx})" title="ลบทะเบียนรถนี้">
                                <i data-lucide="trash-2" style="width:14px;height:14px;"></i>
                            </button>
                        </td>
                    </tr>
                `).join('');
            }
        }

        if (drvTbody) {
            if (this.drivers.length === 0) {
                drvTbody.innerHTML = `<tr><td colspan="3" class="text-center text-muted py-3 small">ยังไม่มีรายชื่อคนขับ กดปุ่ม "+ เพิ่มคนขับ" เพื่อเพิ่มรายชื่อ</td></tr>`;
            } else {
                drvTbody.innerHTML = this.drivers.map((drv, idx) => `
                    <tr data-drv-index="${idx}">
                        <td class="text-center text-muted fw-bold small">${idx + 1}</td>
                        <td>
                            <input type="text" class="form-control form-control-sm driver-name-input"
                                value="${escapeHtml(drv || '')}"
                                placeholder="เช่น อธิกร (ต้อย) 0897535598"
                                onchange="DriverVehicleSettings.updateDriver(${idx}, this.value)">
                        </td>
                        <td class="text-center">
                            <button type="button" class="btn btn-outline-danger btn-sm p-1"
                                onclick="DriverVehicleSettings.removeDriver(${idx})" title="ลบคนขับนี้">
                                <i data-lucide="trash-2" style="width:14px;height:14px;"></i>
                            </button>
                        </td>
                    </tr>
                `).join('');
            }
        }

        if (window.lucide) lucide.createIcons();
    },

    updateVehicle(index, value) {
        if (index >= 0 && index < this.vehicles.length) {
            this.vehicles[index] = value.trim();
        }
    },

    updateDriver(index, value) {
        if (index >= 0 && index < this.drivers.length) {
            this.drivers[index] = value.trim();
        }
    },

    syncFromDOM() {
        const vehInputs = document.querySelectorAll('#vehicleManageTableBody .vehicle-license-input');
        if (vehInputs.length > 0 || this.vehicles.length === 0) {
            this.vehicles = Array.from(vehInputs).map(el => el.value.trim());
        }

        const drvInputs = document.querySelectorAll('#driverManageTableBody .driver-name-input');
        if (drvInputs.length > 0 || this.drivers.length === 0) {
            this.drivers = Array.from(drvInputs).map(el => el.value.trim());
        }
    },

    addVehicle(plate = '') {
        this.syncFromDOM();
        this.vehicles.push(plate);
        this.renderLists();
        const inputs = document.querySelectorAll('#vehicleManageTableBody .vehicle-license-input');
        if (inputs.length > 0) inputs[inputs.length - 1].focus();
    },

    removeVehicle(index) {
        this.syncFromDOM();
        this.vehicles.splice(index, 1);
        this.renderLists();
    },

    addDriver(driverName = '') {
        this.syncFromDOM();
        this.drivers.push(driverName);
        this.renderLists();
        const inputs = document.querySelectorAll('#driverManageTableBody .driver-name-input');
        if (inputs.length > 0) inputs[inputs.length - 1].focus();
    },

    removeDriver(index) {
        this.syncFromDOM();
        this.drivers.splice(index, 1);
        this.renderLists();
    },

    resetDefaults() {
        if (confirm('คุณต้องการคืนค่าเริ่มต้นรายการทะเบียนรถและรายชื่อคนขับหรือไม่?')) {
            this.vehicles = [...Settings.DEFAULT_VEHICLES_LIST];
            this.drivers = [...Settings.DEFAULT_DRIVERS_LIST];
            this.renderLists();
        }
    },

    async save() {
        if (!AppState.isAdmin()) return;

        this.syncFromDOM();

        if (this.vehicles.length === 0) {
            showToast('กรุณาระบุเลขทะเบียนรถอย่างน้อย 1 คัน', 'warning');
            return;
        }

        for (let i = 0; i < this.vehicles.length; i++) {
            if (!this.vehicles[i]) {
                showToast(`กรุณากรอกเลขทะเบียนรถในแถวที่ ${i + 1}`, 'warning');
                return;
            }
        }

        for (let i = 0; i < this.drivers.length; i++) {
            if (!this.drivers[i]) {
                showToast(`กรุณากรอกชื่อพนักงานขับรถในแถวที่ ${i + 1}`, 'warning');
                return;
            }
        }

        const uniqueVehicles = [...new Set(this.vehicles)];
        const uniqueDrivers = [...new Set(this.drivers)];

        const btn = document.getElementById('btnSaveDriverVehicles');
        const origHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังบันทึก...';

        try {
            const payload = {
                action: 'updateSettings',
                username: AppState.user ? AppState.user.username : '',
                password: AppState.user ? AppState.user.password : '',
                settings: {
                    vehicles: JSON.stringify(uniqueVehicles),
                    drivers: JSON.stringify(uniqueDrivers)
                }
            };

            const result = await API.post(payload);
            if (result.success) {
                showToast('บันทึกรายการทะเบียนรถและรายชื่อคนขับสำเร็จ', 'success');
                Settings.data.vehicles = JSON.stringify(uniqueVehicles);
                Settings.data.drivers = JSON.stringify(uniqueDrivers);
                VehicleLogs.populateCarAndDriverOptions();

                const modalEl = document.getElementById('driverVehicleModal');
                const modal = bootstrap.Modal.getInstance(modalEl);
                if (modal) modal.hide();
            } else {
                showToast(result.error || 'เกิดข้อผิดพลาดในการบันทึก', 'error');
            }
        } catch (error) {
            showToast('เกิดข้อผิดพลาดในการเชื่อมต่อ: ' + error.message, 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = origHtml;
            if (window.lucide) lucide.createIcons();
        }
    }
};

// ============================================================
// 📢 ANNOUNCEMENTS MODULE
// ============================================================
// ============================================================
// 🔍 FILTER UTILS
// ============================================================
const FilterUtils = {
    /** Generate HTML for filter inputs based on type */
    updateInputs(prefix) {
        const type = document.getElementById(`${prefix}FilterType`).value;
        const container = document.getElementById(`${prefix}FilterInputs`);
        const outerContainer = document.getElementById(`${prefix}FilterInputsContainer`);
        let html = '';
        const year = new Date().getFullYear();
        const moduleName = prefix === 'ann' ? 'Announcements' : 'VehicleLogs';

        if (outerContainer) {
            if (['daily', 'monthly', 'quarterly', 'yearly'].includes(type)) {
                outerContainer.style.display = 'block';
            } else {
                outerContainer.style.display = 'none';
            }
        }

        switch (type) {
            case 'daily':
                html = `<input type="date" class="form-control form-control-sm" id="${prefix}FilterDate" onchange="${moduleName}.applyFilter()">`;
                break;
            case 'monthly':
                html = `<input type="month" class="form-control form-control-sm" id="${prefix}FilterMonth" onchange="${moduleName}.applyFilter()">`;
                break;
            case 'quarterly':
                html = `
                    <div class="d-flex gap-2">
                        <select class="form-select form-select-sm" id="${prefix}FilterYear" onchange="${moduleName}.applyFilter()">
                            ${this.generateYearOptions(year)}
                        </select>
                        <select class="form-select form-select-sm" id="${prefix}FilterQuarter" onchange="${moduleName}.applyFilter()">
                            <option value="1">ไตรมาส 1 (ม.ค.-มี.ค.)</option>
                            <option value="2">ไตรมาส 2 (เม.ย.-มิ.ย.)</option>
                            <option value="3">ไตรมาส 3 (ก.ค.-ก.ย.)</option>
                            <option value="4">ไตรมาส 4 (ต.ค.-ธ.ค.)</option>
                        </select>
                    </div>`;
                break;
            case 'yearly':
                html = `
                    <select class="form-select form-select-sm" id="${prefix}FilterYear" onchange="${moduleName}.applyFilter()">
                        ${this.generateYearOptions(year)}
                    </select>`;
                break;
            default:
                html = '';
        }
        container.innerHTML = html;
    },

    /** Generate year options (current year +/- 5) */
    generateYearOptions(currentYear) {
        let options = '';
        for (let y = currentYear + 1; y >= currentYear - 5; y--) {
            // Show Buddhist Era in text (Year + 543)
            options += `<option value="${y}" ${y === currentYear ? 'selected' : ''}>${y + 543}</option>`;
        }
        return options;
    },

    /** Get filter criteria from inputs */
    getCriteria(prefix) {
        const type = document.getElementById(`${prefix}FilterType`).value;
        const criteria = { type };

        if (type === 'daily') {
            criteria.date = document.getElementById(`${prefix}FilterDate`).value;
        } else if (type === 'monthly') {
            criteria.month = document.getElementById(`${prefix}FilterMonth`).value; // YYYY-MM
        } else if (type === 'quarterly') {
            criteria.year = document.getElementById(`${prefix}FilterYear`).value;
            criteria.quarter = document.getElementById(`${prefix}FilterQuarter`).value;
        } else if (type === 'yearly') {
            criteria.year = document.getElementById(`${prefix}FilterYear`).value;
        }
        return criteria;
    },

    /** Filter data array based on criteria */
    filterData(data, criteria) {
        if (!data) return [];
        if (criteria.type === 'all') return data;

        const todayStr = new Date().toISOString().split('T')[0];

        if (criteria.type === 'upcoming') {
            // Show today + future, sorted ascending (nearest first)
            const filtered = data.filter(item => {
                if (!item.Date) return false;
                const itemDateStr = Calendar.normalizeDate(item.Date);
                return itemDateStr && itemDateStr >= todayStr;
            });
            filtered.sort((a, b) => new Date(a.Date) - new Date(b.Date));
            return filtered;
        }

        return data.filter(item => {
            if (!item.Date) return false;
            const itemDateStr = Calendar.normalizeDate(item.Date);
            if (!itemDateStr) return false;

            const [y, m, d] = itemDateStr.split('-').map(Number);

            switch (criteria.type) {
                case 'daily':
                    if (!criteria.date) return true;
                    return itemDateStr === criteria.date;
                case 'monthly':
                    if (!criteria.month) return true;
                    return itemDateStr.startsWith(criteria.month);
                case 'quarterly':
                    const q = Math.ceil(m / 3);
                    return String(y) === String(criteria.year) && String(q) === String(criteria.quarter);
                case 'yearly':
                    return String(y) === String(criteria.year);
                default:
                    return true;
            }
        });
    }
};

// ============================================================
// 📢 ANNOUNCEMENTS MODULE
// ============================================================
const Announcements = {
    /** Fetch and render all announcements */
    async load() {
        const listContainer = document.getElementById('announcementsList');
        listContainer.innerHTML = `<div class="loading-spinner"><div class="spinner-border"></div></div>`;

        const result = await API.get({ action: 'getAnnouncements' });

        if (result.success) {
            AppState.announcements = result.data;
            this.applyFilter();
        } else {
            listContainer.innerHTML = errorHTML('ไม่สามารถโหลดข้อมูลการปฏิบัติงานได้', 'Announcements.load()');
        }
    },

    /** Render announcements cards */
    render(data) {
        const listContainer = document.getElementById('announcementsList');
        const tableContainer = document.getElementById('announcementsTableBody');

        if (!data || data.length === 0) {
            listContainer.innerHTML = emptyHTML('ยังไม่มีรายการปฏิบัติงาน');
            tableContainer.innerHTML = '';
            return;
        }

        const today = new Date().toISOString().split('T')[0];

        // Card view
        listContainer.innerHTML = data.map((item, index) => {
            let timeDisplay = '-';
            if (item.Time) {
                timeDisplay = formatTime(item.Time);
                if (item.TimeSuffix) timeDisplay += ' ' + escapeHtml(item.TimeSuffix);
            }
            const isPast = Calendar.normalizeDate(item.Date) < today;

            return `
      <div class="list-card fade-in${isPast ? ' row-past' : ''}" style="animation-delay: ${Math.min(index * 0.035, 0.35)}s">
        <div class="list-card-header">
          <div class="list-card-title">${escapeHtml(item.Title || '')}</div>
          <span style="color:var(--text-tertiary);font-size:12px;white-space:nowrap">#${index + 1}</span>
        </div>
        <div class="list-card-meta">
          <span><i data-lucide="calendar" style="width:12px;height:12px;"></i> ${formatThaiDate(item.Date)}</span>
          <span><i data-lucide="clock" style="width:12px;height:12px;"></i> ${timeDisplay}</span>
          ${item.Location ? `<span><i data-lucide="map-pin" style="width:12px;height:12px;"></i> ${escapeHtml(item.Location)}</span>` : ''}
          ${item.CoopParticipation ? `<span><i data-lucide="users" style="width:12px;height:12px;"></i> ${escapeHtml(item.CoopParticipation)}</span>` : ''}
          ${item.WorkGroup ? `<span><i data-lucide="layers" style="width:12px;height:12px;"></i> ${escapeHtml(item.WorkGroup)}</span>` : ''}
        </div>
        <div class="list-card-body">${escapeHtml(truncate(item.Detail || '', 120))}</div>
        <div class="list-card-footer">
          <span style="font-size:12px;color:var(--text-tertiary)"><i data-lucide="user" style="width:12px;height:12px;"></i> ${escapeHtml(item.PostedBy || '')}</span>
          <div class="list-card-actions">
            ${item.FileURL ? `<a href="${item.FileURL}" target="_blank" class="file-link"><i data-lucide="paperclip" style="width:14px;height:14px;"></i></a>` : ''}
            <button class="btn btn-outline-custom btn-sm" onclick="Announcements.showDetail('${item.ID}')" title="ดูรายละเอียด">
              <i data-lucide="eye" style="width:14px;height:14px;"></i>
            </button>
            ${AppState.isAdmin() ? `
            <button class="btn btn-outline-custom btn-sm" onclick="Announcements.showEdit('${item.ID}')" title="แก้ไข">
              <i data-lucide="pencil" style="width:14px;height:14px;"></i>
            </button>
            <button class="btn btn-danger-custom btn-sm" onclick="Announcements.confirmDelete('${item.ID}')" title="ลบ">
              <i data-lucide="trash-2" style="width:14px;height:14px;"></i>
            </button>
            ` : ''}
          </div>
        </div>
      </div>
    `;
        }).join('');

        // Hidden table for print
        tableContainer.innerHTML = data.map((item, index) => {
            let timeDisplay = '-';
            if (item.Time) {
                timeDisplay = formatTime(item.Time);
                if (item.TimeSuffix) timeDisplay += ' ' + escapeHtml(item.TimeSuffix);
            }
            const isPast = Calendar.normalizeDate(item.Date) < today;
            return `
      <tr class="${isPast ? 'row-past' : ''}">
        <td>${index + 1}</td>
        <td>${formatThaiDate(item.Date)}</td>
        <td>${timeDisplay}</td>
        <td><strong>${escapeHtml(item.Title || '')}</strong><br><small>${truncate(item.Detail || '', 40)}</small></td>
        <td>${escapeHtml(item.Location || '-')}</td>
        <td>${escapeHtml(item.CoopParticipation || '-')}</td>
        <td>${escapeHtml(item.WorkGroup || '-')}</td>
        <td>${item.FileURL ? 'มี' : '-'}</td>
        <td>${escapeHtml(item.PostedBy || '')}</td>
        <td></td>
      </tr>
    `;
        }).join('');

        setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 10);
    },

    /** Show detail modal */
    showDetail(id) {
        const item = AppState.announcements.find(a => a.ID === id);
        if (!item) return;

        // Format time for display
        let timeDisplay = '-';
        if (item.Time) {
            timeDisplay = formatTime(item.Time);
            if (item.TimeSuffix) timeDisplay += ' ' + escapeHtml(item.TimeSuffix);
        }

        document.getElementById('detailModalTitle').textContent = item.Title;
        const detailBody = document.getElementById('detailModalBody');
        detailBody.innerHTML = `
      <p><strong>เรื่อง:</strong> ${escapeHtml(item.Title || '-')}</p>
      <p><strong>วันที่:</strong> ${formatThaiDate(item.Date)}</p>
      <p><strong>เวลา:</strong> ${timeDisplay}</p>
      <p><strong>สถานที่:</strong> ${escapeHtml(item.Location || '-')}</p>
      <p><strong>สหกรณ์จังหวัดระยอง:</strong> ${escapeHtml(item.CoopParticipation || '-')}</p>
      <p><strong>กลุ่มงาน:</strong> ${escapeHtml(item.WorkGroup || '-')}</p>
      ${item.FileURL ? `<p><strong>เอกสารแนบ:</strong> <a href="${item.FileURL}" target="_blank" class="file-link"><i data-lucide="download" style="width:14px;height:14px;"></i> ดาวน์โหลดไฟล์</a></p>` : ''}
      <hr style="border-color: var(--border-light);">
      <div class="detail-text">${escapeHtml(item.Detail || 'ไม่มีรายละเอียด')}</div>
      <hr style="border-color: var(--border-light);">
      <p class="small" style="text-align: right;color:var(--text-tertiary)"><strong>โพสต์โดย:</strong> ${item.PostedBy}</p>
    `;
        const modalEl = document.getElementById('detailModal');
        const modalDialog = modalEl.querySelector('.modal-dialog');
        modalEl.classList.remove('vehicle-modal');
        if (modalDialog) {
            modalDialog.classList.remove('modal-xl');
            modalDialog.classList.add('modal-lg');
        }
        renderLucideIcons(detailBody);
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    },

    /** Show add form modal */
    showAdd() {
        document.getElementById('annFormTitle').textContent = 'เพิ่มงานใหม่';
        document.getElementById('annFormId').value = '';
        document.getElementById('annTitle').value = '';
        document.getElementById('annDate').value = new Date().toISOString().split('T')[0];

        // Populate and set default time (e.g., nearest hour or 09:00)
        this.populateTimeSelects();
        // Remove default time to prevent errors
        document.getElementById('annTimeHour').value = '';
        document.getElementById('annTimeMinute').value = '';

        document.getElementById('annTimeSuffix').value = 'น.';
        document.getElementById('annLocation').value = '';
        document.getElementById('annCoopParticipation').value = '';
        document.getElementById('annWorkGroup').value = '';
        document.getElementById('annDetail').value = '';
        document.getElementById('annFile').value = '';
        document.getElementById('annFileURL').value = '';
        const existingWrap = document.getElementById('annExistingFileWrap');
        if (existingWrap) {
            existingWrap.style.display = 'none';
            existingWrap.innerHTML = '';
        }
        bootstrap.Modal.getOrCreateInstance(document.getElementById('annFormModal')).show();
    },

    /** Clear existing file attachment in announcement edit form */
    clearExistingFile() {
        document.getElementById('annFileURL').value = '';
        const existingWrap = document.getElementById('annExistingFileWrap');
        if (existingWrap) {
            existingWrap.innerHTML = '<span style="color:var(--text-tertiary);">ยกเลิกไฟล์แนบเดิมแล้ว (กดบันทึกเพื่อยืนยัน)</span>';
        }
    },

    /** Populate hour and minute selects */
    populateTimeSelects() {
        const hourSelect = document.getElementById('annTimeHour');
        const minuteSelect = document.getElementById('annTimeMinute');

        // Clear existing options
        hourSelect.innerHTML = '<option value="" selected disabled>ชม.</option>';
        minuteSelect.innerHTML = '<option value="" selected disabled>นาที</option>';

        // Hours 00-23
        for (let i = 0; i < 24; i++) {
            const val = String(i).padStart(2, '0');
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = val;
            hourSelect.appendChild(opt);
        }

        // Minutes 00-59
        for (let i = 0; i < 60; i++) {
            const val = String(i).padStart(2, '0');
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = val;
            minuteSelect.appendChild(opt);
        }
    },

    /** Show edit form modal */
    showEdit(id) {
        const item = AppState.announcements.find(a => a.ID === id);
        if (!item) return;

        document.getElementById('annFormTitle').textContent = 'แก้ไขงาน';
        document.getElementById('annFormId').value = item.ID;
        document.getElementById('annTitle').value = item.Title || '';
        document.getElementById('annDate').value = Calendar.normalizeDate(item.Date) || '';

        // Populate select options first
        this.populateTimeSelects();

        // Parse time string (HH:mm) to set selects
        const timeStr = parseTimeForInput(item.Time); // Returns HH:mm or ''
        if (timeStr && timeStr.includes(':')) {
            const [h, m] = timeStr.split(':');
            document.getElementById('annTimeHour').value = h;
            document.getElementById('annTimeMinute').value = m;
        } else {
            // Default if empty
            document.getElementById('annTimeHour').value = '';
            document.getElementById('annTimeMinute').value = '';
        }

        document.getElementById('annTimeSuffix').value = item.TimeSuffix || 'น.';
        document.getElementById('annLocation').value = item.Location || '';
        document.getElementById('annCoopParticipation').value = item.CoopParticipation || '';
        document.getElementById('annWorkGroup').value = item.WorkGroup || '';
        document.getElementById('annDetail').value = item.Detail || '';
        document.getElementById('annFile').value = '';
        document.getElementById('annFileURL').value = item.FileURL || '';
        const existingWrap = document.getElementById('annExistingFileWrap');
        if (existingWrap) {
            if (item.FileURL) {
                existingWrap.style.display = 'flex';
                existingWrap.className = 'mt-2 small align-items-center gap-2 flex-wrap';
                existingWrap.innerHTML = `
                    <a href="${escapeHtml(item.FileURL)}" target="_blank" class="file-link">
                        <i data-lucide="paperclip" style="width:13px;height:13px;"></i> ดูไฟล์แนบเดิม
                    </a>
                    <button type="button" class="btn btn-outline-danger btn-sm py-0 px-2" style="min-height:26px;font-size:11.5px;" onclick="Announcements.clearExistingFile()">
                        <i data-lucide="x" style="width:12px;height:12px;"></i> ลบไฟล์เดิม
                    </button>
                `;
            } else {
                existingWrap.style.display = 'none';
                existingWrap.innerHTML = '';
            }
        }
        bootstrap.Modal.getOrCreateInstance(document.getElementById('annFormModal')).show();
        if (window.lucide) lucide.createIcons();
    },

    /** Save announcement (add or update) */
    async save() {
        const id = document.getElementById('annFormId').value;
        const title = document.getElementById('annTitle').value.trim();
        const date = document.getElementById('annDate').value;
        // Combine hour and minute (default minute to '00' if hour is selected)
        const hour = document.getElementById('annTimeHour').value;
        const minute = document.getElementById('annTimeMinute').value;
        let time = '';
        if (hour) {
            time = `${hour}:${minute || '00'}`;
        }

        const timeSuffix = document.getElementById('annTimeSuffix').value;
        const location = document.getElementById('annLocation').value.trim();
        const coopParticipation = document.getElementById('annCoopParticipation').value;
        const workGroup = document.getElementById('annWorkGroup').value.trim();
        const detail = document.getElementById('annDetail').value.trim();
        let fileURL = document.getElementById('annFileURL').value;
        const fileInput = document.getElementById('annFile');
        const sendNotification = document.getElementById('annSendNotification').checked;

        if (!title) {
            showToast('กรุณากรอกเรื่อง', 'error');
            return;
        }
        if (!date) {
            showToast('กรุณาระบุวันที่', 'error');
            return;
        }

        const saveBtn = document.getElementById('btnSaveAnn');
        const origBtnHtml = saveBtn ? saveBtn.innerHTML : '';
        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังบันทึก...';
        }

        try {
            // Handle file upload if selected
            if (fileInput.files.length > 0) {
                if (saveBtn) {
                    saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังอัปโหลดไฟล์...';
                }
                showToast('กำลังอัปโหลดไฟล์...', 'info');
                const uploadResult = await uploadFile(fileInput.files[0]);
                if (uploadResult.success) {
                    fileURL = uploadResult.fileURL;
                } else {
                    showToast(uploadResult.error || 'อัปโหลดไฟล์ล้มเหลว', 'error');
                    return;
                }
                if (saveBtn) {
                    saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังบันทึก...';
                }
            }

            const action = id ? 'updateAnnouncement' : 'addAnnouncement';
            const payload = { action, title, date, time, timeSuffix, location, coopParticipation, workGroup, detail, fileURL, sendNotification };
            if (id) payload.id = id;

            const result = await API.post(payload);

            if (result.success) {
                showToast(result.message, 'success');
                bootstrap.Modal.getInstance(document.getElementById('annFormModal')).hide();
                await Promise.all([this.load(), Calendar.load()]);
                Dashboard.load();
            } else {
                showToast(result.error, 'error');
            }
        } finally {
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = origBtnHtml;
                if (window.lucide) lucide.createIcons();
            }
        }
    },

    /** Apply filter */
    applyFilter() {
        const criteria = FilterUtils.getCriteria('ann');
        let filtered = FilterUtils.filterData(AppState.announcements, criteria);

        // Apply instant search filter
        const searchInput = document.getElementById('annSearch');
        if (searchInput) {
            const query = searchInput.value.trim().toLowerCase();
            if (query) {
                filtered = filtered.filter(item => {
                    const title = (item.Title || '').toLowerCase();
                    const detail = (item.Detail || '').toLowerCase();
                    const location = (item.Location || '').toLowerCase();
                    const coop = (item.CoopParticipation || '').toLowerCase();
                    const workgroup = (item.WorkGroup || '').toLowerCase();
                    const postedby = (item.PostedBy || '').toLowerCase();
                    return title.includes(query) ||
                           detail.includes(query) ||
                           location.includes(query) ||
                           coop.includes(query) ||
                           workgroup.includes(query) ||
                           postedby.includes(query);
                });
            }
        }
        this.render(filtered);
    },

    /** Reset filter */
    resetFilter() {
        const searchInput = document.getElementById('annSearch');
        if (searchInput) searchInput.value = '';
        document.getElementById('annFilterType').value = 'all';
        FilterUtils.updateInputs('ann');
        this.applyFilter();
    },

    /** Confirm and delete announcement */
    async confirmDelete(id) {
        if (!confirm('ต้องการลบรายการนี้หรือไม่?')) return;

        const result = await API.post({ action: 'deleteAnnouncement', id });

        if (result.success) {
            showToast(result.message, 'success');
            await Promise.all([this.load(), Calendar.load()]);
            Dashboard.load();
        } else {
            showToast(result.error, 'error');
        }
    }
};

// ============================================================
// 🚗 VEHICLE LOGS MODULE
// ============================================================
const VehicleLogs = {
    editFromCalendar: false,
    copyTemplates: [],
    _highlightTimer: null,

    /** Fetch and render all vehicle logs */
    async load() {
        const listContainer = document.getElementById('vehicleList');
        listContainer.innerHTML = `<div class="loading-spinner"><div class="spinner-border"></div></div>`;

        const result = await API.get({ action: 'getVehicleLogs' });

        if (result.success) {
            AppState.vehicleLogs = result.data;
            this.applyFilter();
        } else {
            listContainer.innerHTML = errorHTML('ไม่สามารถโหลดข้อมูลการขอใช้รถได้', 'VehicleLogs.load()');
        }
    },

    /** Render vehicle logs cards */
    render(data) {
        const listContainer = document.getElementById('vehicleList');
        const tableContainer = document.getElementById('vehicleTableBody');

        if (!data || data.length === 0) {
            listContainer.innerHTML = emptyHTML('ยังไม่มีบันทึกการใช้รถ');
            tableContainer.innerHTML = '';
            return;
        }

        const today = new Date().toISOString().split('T')[0];

        // Card view
        listContainer.innerHTML = data.map((item, index) => {
            const isPast = Calendar.normalizeDate(item.Date) < today;
            const statusClass = (item.Status || '').toLowerCase();
            const statusLabel = item.Status === 'Pending' ? 'Prebook (รอดำเนินการ)' : escapeHtml(item.Status || '');

            // Encode data for quick status change dropdown
            const evData = {
                id: item.ID,
                date: item.Date,
                label: item.CarLicense || '',
                purpose: item.Purpose || '',
                destination: item.Destination || '',
                requestor: item.Requestor || item.requestor || '',
                passengerCount: item.PassengerCount || 1,
                departureTime: item.DepartureTime || '',
                returnTime: item.ReturnTime || '',
                driver: item.Driver || ''
            };
            const evB64 = btoa(encodeURIComponent(JSON.stringify(evData)));

            const allStatuses = [
                { value: 'Pending',   label: 'Pending (รอดำเนินการ)',  cls: 'bg-pending' },
                { value: 'Approved',  label: 'Approved (อนุมัติ)',     cls: 'bg-approved' },
                { value: 'Completed', label: 'Completed (เสร็จสิ้น)', cls: 'bg-completed' },
                { value: 'Cancelled', label: 'Cancelled (ยกเลิก)',     cls: 'bg-cancelled' },
            ];

            let quickStatusHtml = '';
            if (AppState.isAdmin()) {
                const dropdownItems = allStatuses
                    .filter(s => s.value !== item.Status)
                    .map(s => `<li><button class="dropdown-item d-flex align-items-center gap-2 py-2" onclick="VehicleLogs.quickUpdateStatus('${evB64}', '${s.value}')"><span class="status-indicator-dot ${s.cls}"></span>${s.label}</button></li>`)
                    .join('');

                quickStatusHtml = `
                    <div class="dropdown d-inline-block">
                        <button class="btn btn-outline-custom btn-sm dropdown-toggle py-1 px-2 d-flex align-items-center gap-1" type="button" data-bs-toggle="dropdown" aria-expanded="false" style="font-size: 11px; min-height: 32px;">
                          <i data-lucide="refresh-cw" style="width:11px;height:11px;"></i> สถานะ
                        </button>
                        <ul class="dropdown-menu shadow-sm border-0" style="font-size:0.85em; border-radius: 12px; overflow: hidden;">
                            ${dropdownItems}
                        </ul>
                    </div>
                `;
            }

            return `
      <div class="list-card border-${statusClass} fade-in${isPast ? ' row-past' : ''}" style="animation-delay: ${Math.min(index * 0.035, 0.35)}s">
        <div class="list-card-header">
          <div class="list-card-title">${escapeHtml(item.Purpose || '-')}</div>
          <span class="badge-status badge-${statusClass}">${statusLabel}</span>
        </div>
        <div class="list-card-meta">
          <span><i data-lucide="calendar" style="width:12px;height:12px;"></i> ${formatThaiDate(item.Date)}</span>
          <span><i data-lucide="car" style="width:12px;height:12px;"></i> ${escapeHtml(item.CarLicense || '')}</span>
          <span><i data-lucide="clock" style="width:12px;height:12px;"></i> ${formatTime(item.DepartureTime)} - ${formatTime(item.ReturnTime)}</span>
          ${item.Destination ? `<span><i data-lucide="map-pin" style="width:12px;height:12px;"></i> ${escapeHtml(item.Destination)}</span>` : ''}
        </div>
        <div class="list-card-body">
          ผู้ขอ: <strong>${escapeHtml(item.Requestor || item.requestor || '-')}</strong>
          <span style="color:var(--text-tertiary)"> · ${escapeHtml(item.PassengerCount || 1)} คน · พนักงานขับ: ${item.Driver === 'พนักงานขับรถลา' ? '<span style="color:var(--accent-danger);font-weight:bold;">' + escapeHtml(item.Driver) + '</span>' : escapeHtml(item.Driver || '-')}</span>
          ${item.Status === 'Cancelled' ? `<p class="mt-2 mb-0 p-2 rounded small" style="background: var(--accent-danger-subtle); border-left: 3px solid var(--accent-danger); color: var(--accent-danger);"><i data-lucide="x-circle" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> <strong>เหตุผลที่ยกเลิก:</strong> ${escapeHtml(item.CancelReason || 'ไม่ระบุ')}</p>` : ''}
        </div>
        <div class="list-card-footer">
          <span style="font-size:12px;color:var(--text-tertiary)">#${index + 1}</span>
          <div class="list-card-actions">
            ${quickStatusHtml}
            ${AppState.isAdmin() ? `
            <button class="btn btn-outline-custom btn-sm" onclick="VehicleLogs.showDuplicate('${escapeHtml(item.ID)}')" title="คัดลอกไปสร้างรายการใหม่">
              <i data-lucide="copy" style="width:14px;height:14px;"></i>
            </button>
            <button class="btn btn-outline-custom btn-sm" onclick="ExportUtils.printVehicleForm('${item.ID}')" title="พิมพ์ใบขออนุญาต">
              <i data-lucide="printer" style="width:14px;height:14px;"></i>
            </button>
            <button class="btn btn-outline-custom btn-sm" onclick="VehicleLogs.showEdit('${item.ID}')" title="แก้ไข">
              <i data-lucide="pencil" style="width:14px;height:14px;"></i>
            </button>
            <button class="btn btn-danger-custom btn-sm" onclick="VehicleLogs.confirmDelete('${item.ID}')" title="ลบ">
              <i data-lucide="trash-2" style="width:14px;height:14px;"></i>
            </button>
            ` : ''}
          </div>
        </div>
      </div>
    `;
        }).join('');

        // Hidden table for print
        tableContainer.innerHTML = data.map((item, index) => {
            const isPast = Calendar.normalizeDate(item.Date) < today;
            return `
      <tr class="${isPast ? 'row-past' : ''}">
        <td>${index + 1}</td>
        <td>${formatThaiDate(item.Date)}</td>
        <td>${formatTime(item.DepartureTime)}</td>
        <td>${formatTime(item.ReturnTime)}</td>
        <td>${escapeHtml(item.CarLicense || '')}</td>
        <td>${escapeHtml(item.Purpose || '-')}</td>
        <td>${escapeHtml(item.Destination || '')}</td>
        <td>${escapeHtml(item.Requestor || item.requestor || '-')} (${escapeHtml(item.PassengerCount || 1)} คน)</td>
        <td>${escapeHtml(item.Driver || '')}</td>
        <td>${escapeHtml(item.Status || '')}</td>
        <td></td>
      </tr>
    `;
        }).join('');

        setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 10);
    },

    /** Populate car licenses and driver options independently from settings */
    populateCarAndDriverOptions(selectedCar = '', selectedDriver = '') {
        const carSelect = document.getElementById('vehCarLicense');
        const driverSelect = document.getElementById('vehDriver');
        if (!carSelect || !driverSelect) return;

        // Retain current selection if not explicitly provided
        if (!selectedCar && carSelect.value) selectedCar = carSelect.value;
        if (!selectedDriver && driverSelect.value) selectedDriver = driverSelect.value;

        // Build Car License options
        const carLicenses = [...Settings.getVehicles()];
        if (selectedCar && !carLicenses.includes(selectedCar)) {
            carLicenses.push(selectedCar);
        }

        let carHtml = '<option value="" selected disabled>เลือกทะเบียนรถ</option>';
        carLicenses.forEach(license => {
            carHtml += `<option value="${escapeHtml(license)}">${escapeHtml(license)}</option>`;
        });
        carSelect.innerHTML = carHtml;
        if (selectedCar) carSelect.value = selectedCar;

        // Build Driver options (independent of vehicle license plates)
        const drivers = [...Settings.getDrivers()];
        if (selectedDriver && !drivers.includes(selectedDriver) && selectedDriver !== 'ผู้ขอใช้รถขับเอง' && selectedDriver !== 'พนักงานขับรถลา') {
            drivers.push(selectedDriver);
        }

        let driverHtml = '<option value="" selected disabled>เลือกพนักงานขับรถ</option>';
        drivers.forEach(driver => {
            driverHtml += `<option value="${escapeHtml(driver)}">${escapeHtml(driver)}</option>`;
        });
        if (drivers.length > 0) {
            driverHtml += `<option disabled>──────────</option>`;
        }
        driverHtml += `<option value="ผู้ขอใช้รถขับเอง">ผู้ขอใช้รถขับเอง</option>`;
        driverHtml += `<option value="พนักงานขับรถลา">พนักงานขับรถลา</option>`;
        driverSelect.innerHTML = driverHtml;
        if (selectedDriver) driverSelect.value = selectedDriver;
    },

    /** Build grouped copy templates by unique (requestor + destination) excluding cancelled logs */
    buildCopyTemplates() {
        const logs = AppState.vehicleLogs || [];
        const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
        const groups = new Map();

        logs.forEach((item, index) => {
            if (!item || item.Status === 'Cancelled') return;
            const requestor = String(item.Requestor || item.requestor || '').trim();
            const destination = String(item.Destination || '').trim();
            if (!requestor || !destination) return;

            const key = `${norm(requestor)}||${norm(destination)}`;
            const dateStr = Calendar.normalizeDate(item.Date) || '';
            const timestamp = String(item.Timestamp || '');

            if (!groups.has(key)) {
                groups.set(key, {
                    key,
                    requestor,
                    destination,
                    purpose: String(item.Purpose || '').trim(),
                    passengerCount: item.PassengerCount || 1,
                    departureTime: item.DepartureTime || '',
                    returnTime: item.ReturnTime || '',
                    latestDate: dateStr,
                    latestTimestamp: timestamp,
                    latestIndex: index,
                    latestItem: item,
                    count: 1
                });
            } else {
                const g = groups.get(key);
                g.count += 1;

                const isNewerDate = dateStr && (!g.latestDate || dateStr > g.latestDate);
                const isSameDateNewerTs = dateStr === g.latestDate && (
                    (timestamp && g.latestTimestamp && timestamp > g.latestTimestamp) ||
                    (!timestamp && !g.latestTimestamp && index < g.latestIndex)
                );

                if (isNewerDate || isSameDateNewerTs) {
                    g.requestor = requestor;
                    g.destination = destination;
                    g.purpose = String(item.Purpose || '').trim();
                    g.passengerCount = item.PassengerCount || 1;
                    g.departureTime = item.DepartureTime || '';
                    g.returnTime = item.ReturnTime || '';
                    g.latestDate = dateStr;
                    g.latestTimestamp = timestamp;
                    g.latestIndex = index;
                    g.latestItem = item;
                }
            }
        });

        const sorted = Array.from(groups.values()).sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            if (b.latestDate !== a.latestDate) return b.latestDate.localeCompare(a.latestDate);
            return b.latestTimestamp.localeCompare(a.latestTimestamp);
        });

        this.copyTemplates = sorted.map((t, idx) => ({ ...t, _idx: idx }));
        return this.copyTemplates;
    },

    /** Render the Quick Copy panel (top 5 frequent/recent templates) */
    renderCopyPanel() {
        const panel = document.getElementById('vehCopyPanel');
        const chipsWrap = document.getElementById('vehCopyQuickChipsWrap');
        const chipsEl = document.getElementById('vehCopyQuickChips');
        const searchInput = document.getElementById('vehCopySearchInput');
        const clearBtn = document.getElementById('vehCopySearchClear');
        const resultsEl = document.getElementById('vehCopySearchResults');

        if (!panel) return;

        const templates = this.buildCopyTemplates();

        if (searchInput) searchInput.value = '';
        if (clearBtn) clearBtn.style.display = 'none';
        if (resultsEl) {
            resultsEl.style.display = 'none';
            resultsEl.innerHTML = '';
        }

        if (templates.length === 0) {
            panel.style.display = 'none';
            return;
        }

        panel.style.display = 'block';
        if (chipsWrap && chipsEl) {
            const topItems = templates.slice(0, 5);
            chipsEl.innerHTML = topItems.map(t => {
                const tooltip = `${t.requestor} → ${t.destination}${t.purpose ? ` (${t.purpose})` : ''}`;
                const countBadge = t.count > 1 ? `<span class="veh-copy-count">×${t.count}</span>` : '';
                return `<button type="button" class="veh-copy-chip" onclick="VehicleLogs.applyTemplateByIndex(${t._idx})" title="${escapeHtml(tooltip)}">
                    <span class="veh-copy-chip-text">${escapeHtml(truncate(t.requestor, 22))} <span class="veh-copy-arrow">→</span> ${escapeHtml(truncate(t.destination, 24))}</span>
                    ${countBadge}
                </button>`;
            }).join('');
            chipsWrap.style.display = 'block';
        }

        if (window.lucide) lucide.createIcons();
    },

    /** Filter copy templates from search input */
    filterCopyTemplates(query) {
        const clearBtn = document.getElementById('vehCopySearchClear');
        const resultsEl = document.getElementById('vehCopySearchResults');
        const trimmed = String(query || '').trim().toLowerCase();

        if (clearBtn) clearBtn.style.display = trimmed ? 'inline-flex' : 'none';
        if (!resultsEl) return;

        if (!trimmed) {
            resultsEl.style.display = 'none';
            resultsEl.innerHTML = '';
            return;
        }

        const matches = this.copyTemplates.filter(t => {
            return t.requestor.toLowerCase().includes(trimmed) ||
                   t.destination.toLowerCase().includes(trimmed) ||
                   t.purpose.toLowerCase().includes(trimmed);
        }).slice(0, 8);

        if (matches.length === 0) {
            resultsEl.innerHTML = `<div class="veh-copy-empty">ไม่พบรายการที่ตรงกับคำค้นหา</div>`;
        } else {
            resultsEl.innerHTML = matches.map(t => {
                const timeRange = (t.departureTime || t.returnTime)
                    ? `${formatTime(t.departureTime)} - ${formatTime(t.returnTime)}`
                    : 'ไม่ระบุเวลา';
                const countText = t.count > 1 ? `<span class="veh-copy-result-badge">เคยใช้ ${t.count} ครั้ง</span>` : `<span class="veh-copy-result-badge single">ล่าสุด</span>`;
                return `<button type="button" class="veh-copy-result-item" onclick="VehicleLogs.applyTemplateByIndex(${t._idx})">
                    <div class="veh-copy-result-top">
                        <span class="veh-copy-result-title">${escapeHtml(t.requestor)} <span class="veh-copy-arrow">→</span> ${escapeHtml(t.destination)}</span>
                        ${countText}
                    </div>
                    <div class="veh-copy-result-meta">
                        ${t.purpose ? `<span>${escapeHtml(truncate(t.purpose, 56))}</span>` : '<span>ไม่ระบุจุดประสงค์</span>'}
                        <span>· ${escapeHtml(t.passengerCount || 1)} คน · ${escapeHtml(timeRange)}</span>
                    </div>
                </button>`;
            }).join('');
        }

        resultsEl.style.display = 'block';
        if (window.lucide) lucide.createIcons();
    },

    /** Clear Quick Copy search input */
    clearCopySearch() {
        const searchInput = document.getElementById('vehCopySearchInput');
        const clearBtn = document.getElementById('vehCopySearchClear');
        const resultsEl = document.getElementById('vehCopySearchResults');
        if (searchInput) {
            searchInput.value = '';
            searchInput.focus();
        }
        if (clearBtn) clearBtn.style.display = 'none';
        if (resultsEl) {
            resultsEl.style.display = 'none';
            resultsEl.innerHTML = '';
        }
    },

    /** Apply a template from this.copyTemplates by index */
    applyTemplateByIndex(idx) {
        const t = this.copyTemplates[idx];
        if (!t) return;
        this.applyCopyData(t.latestItem, { count: t.count });

        const searchInput = document.getElementById('vehCopySearchInput');
        const clearBtn = document.getElementById('vehCopySearchClear');
        const resultsEl = document.getElementById('vehCopySearchResults');
        const reqSug = document.getElementById('vehRequestorSuggestions');
        if (searchInput) searchInput.value = '';
        if (clearBtn) clearBtn.style.display = 'none';
        if (resultsEl) {
            resultsEl.style.display = 'none';
            resultsEl.innerHTML = '';
        }
        if (reqSug) reqSug.style.display = 'none';
    },

    /** Apply copied trip data while intentionally leaving car license and driver BLANK */
    applyCopyData(item, options = {}) {
        if (!item) return;

        const req = String(item.Requestor || item.requestor || '').trim();
        const dest = String(item.Destination || '').trim();

        // Populate reusable trip details
        document.getElementById('vehPurpose').value = item.Purpose || '';
        document.getElementById('vehDestination').value = item.Destination || '';
        document.getElementById('vehRequestor').value = req;
        document.getElementById('vehPassengerCount').value = item.PassengerCount || 1;
        document.getElementById('vehDepartureTime').value = parseTimeForInput(item.DepartureTime);
        document.getElementById('vehReturnTime').value = parseTimeForInput(item.ReturnTime);

        // Intentionally leave car license & driver BLANK so admin verifies availability
        document.getElementById('vehFormId').value = '';
        document.getElementById('vehCarLicense').value = '';
        document.getElementById('vehDriver').value = '';
        document.getElementById('vehStatus').value = 'Approved';
        document.getElementById('vehCancelReason').value = '';
        document.getElementById('vehCancelReasonGroup').style.display = 'none';
        const notifEl = document.getElementById('vehSendNotification');
        if (notifEl) notifEl.checked = false;

        const dateEl = document.getElementById('vehDate');
        if (dateEl && (options.resetDate || !dateEl.value)) {
            dateEl.value = new Date().toISOString().split('T')[0];
        }

        // Clear conflict warnings
        const warnEl = document.getElementById('vehConflictWarning');
        if (warnEl) warnEl.style.display = 'none';
        const drvWarnEl = document.getElementById('vehDriverConflictWarning');
        if (drvWarnEl) drvWarnEl.style.display = 'none';
        this.checkConflicts();

        // Show feedback banner
        const banner = document.getElementById('vehCopiedBanner');
        const bannerText = document.getElementById('vehCopiedBannerText');
        if (banner && bannerText) {
            bannerText.innerHTML = `ดึงข้อมูล "<strong>${escapeHtml(req || '-')}</strong> → <strong>${escapeHtml(dest || '-')}</strong>" แล้ว — กรุณาตรวจสอบวันที่ และเลือกทะเบียนรถ/พนักงานขับรถ`;
            banner.style.display = 'flex';
        }

        // Subtle brief highlight on copied vs attention fields
        const copiedIds = ['vehPurpose', 'vehDestination', 'vehRequestor', 'vehPassengerCount', 'vehDepartureTime', 'vehReturnTime'];
        const attentionIds = ['vehDate', 'vehCarLicense', 'vehDriver'];

        if (this._highlightTimer) clearTimeout(this._highlightTimer);
        copiedIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.classList.remove('veh-field-copied');
                void el.offsetWidth;
                el.classList.add('veh-field-copied');
            }
        });
        attentionIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.classList.remove('veh-field-attention');
                void el.offsetWidth;
                el.classList.add('veh-field-attention');
            }
        });
        this._highlightTimer = setTimeout(() => {
            copiedIds.forEach(id => document.getElementById(id)?.classList.remove('veh-field-copied'));
            attentionIds.forEach(id => document.getElementById(id)?.classList.remove('veh-field-attention'));
        }, 1400);

        if (window.lucide) lucide.createIcons();
    },

    /** Reset fields filled by copy back to blank Add mode */
    resetCopiedForm() {
        document.getElementById('vehPurpose').value = '';
        document.getElementById('vehDestination').value = '';
        document.getElementById('vehRequestor').value = '';
        document.getElementById('vehPassengerCount').value = '1';
        document.getElementById('vehDepartureTime').value = '';
        document.getElementById('vehReturnTime').value = '';
        document.getElementById('vehCarLicense').value = '';
        document.getElementById('vehDriver').value = '';
        document.getElementById('vehStatus').value = 'Approved';
        document.getElementById('vehCancelReason').value = '';
        document.getElementById('vehCancelReasonGroup').style.display = 'none';
        const notifEl = document.getElementById('vehSendNotification');
        if (notifEl) notifEl.checked = false;

        const banner = document.getElementById('vehCopiedBanner');
        if (banner) banner.style.display = 'none';
        const reqSug = document.getElementById('vehRequestorSuggestions');
        if (reqSug) reqSug.style.display = 'none';

        document.getElementById('vehFormTitle').textContent = 'เพิ่มบันทึกการใช้รถ';
        this.checkConflicts();
        document.getElementById('vehRequestor')?.focus();
    },

    /** Show smart inline destination suggestions when typing requestor in Add mode */
    updateRequestorSuggestions() {
        const container = document.getElementById('vehRequestorSuggestions');
        const formId = document.getElementById('vehFormId')?.value;
        if (!container) return;

        if (formId || !this.copyTemplates || this.copyTemplates.length === 0) {
            container.style.display = 'none';
            container.innerHTML = '';
            return;
        }

        const query = String(document.getElementById('vehRequestor')?.value || '').trim().toLowerCase();
        const currentDest = String(document.getElementById('vehDestination')?.value || '').trim().toLowerCase();
        if (!query) {
            container.style.display = 'none';
            container.innerHTML = '';
            return;
        }

        const matches = this.copyTemplates.filter(t => t.requestor.toLowerCase().includes(query)).slice(0, 4);
        if (
            matches.length === 0 ||
            (matches.length === 1 && matches[0].requestor.toLowerCase() === query && matches[0].destination.toLowerCase() === currentDest)
        ) {
            container.style.display = 'none';
            container.innerHTML = '';
            return;
        }

        const chips = matches.map(t => {
            const countBadge = t.count > 1 ? `<span class="veh-copy-count">×${t.count}</span>` : '';
            const title = `${t.requestor} → ${t.destination}${t.purpose ? ` (${t.purpose})` : ''}`;
            return `<button type="button" class="veh-inline-chip" onclick="VehicleLogs.applyTemplateByIndex(${t._idx})" title="${escapeHtml(title)}">
                <span>${escapeHtml(truncate(t.destination, 28))}</span>
                ${countBadge}
            </button>`;
        }).join('');

        container.innerHTML = `<span class="veh-inline-label"><i data-lucide="history" style="width:12px;height:12px;"></i> พบประวัติเดิม:</span>${chips}`;
        container.style.display = 'flex';
        if (window.lucide) lucide.createIcons();
    },

    /** Open Add modal pre-filled from an existing log ID (car & driver left blank) */
    showDuplicate(id) {
        const item = AppState.vehicleLogs.find(v => v.ID === id);
        if (!item) {
            showToast('ไม่พบรายการที่ต้องการคัดลอก', 'error');
            return;
        }

        // Close detail modal if open
        const detailModalEl = document.getElementById('detailModal');
        if (detailModalEl) {
            const detailModalInstance = bootstrap.Modal.getInstance(detailModalEl);
            if (detailModalInstance) detailModalInstance.hide();
        }

        this.editFromCalendar = false;
        this.showAdd();
        document.getElementById('vehFormTitle').textContent = 'เพิ่มบันทึกการใช้รถ (คัดลอกข้อมูลเดิม)';
        this.applyCopyData(item, { resetDate: true });
    },

    /** Show add form modal */
    showAdd() {
        this.populateCarAndDriverOptions('', '');

        document.getElementById('vehFormTitle').textContent = 'เพิ่มบันทึกการใช้รถ';
        document.getElementById('vehFormId').value = '';
        document.getElementById('vehDate').value = new Date().toISOString().split('T')[0];
        document.getElementById('vehCarLicense').value = '';
        document.getElementById('vehPurpose').value = '';
        document.getElementById('vehDestination').value = '';
        document.getElementById('vehRequestor').value = '';
        document.getElementById('vehPassengerCount').value = '1';
        document.getElementById('vehDepartureTime').value = '';
        document.getElementById('vehReturnTime').value = '';

        document.getElementById('vehDriver').value = '';
        document.getElementById('vehStatus').value = 'Approved';
        document.getElementById('vehCancelReason').value = '';
        document.getElementById('vehCancelReasonGroup').style.display = 'none';
        const notifEl = document.getElementById('vehSendNotification');
        if (notifEl) notifEl.checked = false;
        document.getElementById('vehConflictWarning').style.display = 'none';
        const drvWarn = document.getElementById('vehDriverConflictWarning');
        if (drvWarn) drvWarn.style.display = 'none';
        const banner = document.getElementById('vehCopiedBanner');
        if (banner) banner.style.display = 'none';
        const reqSug = document.getElementById('vehRequestorSuggestions');
        if (reqSug) reqSug.style.display = 'none';

        this.renderCopyPanel();

        // Lazy-fetch vehicle logs if cache is empty so Quick Copy panel populates in Add mode
        if (!AppState.vehicleLogs || AppState.vehicleLogs.length === 0) {
            API.get({ action: 'getVehicleLogs' }, { silent: true }).then(result => {
                if (result && result.success && Array.isArray(result.data)) {
                    AppState.vehicleLogs = result.data;
                    const formIdEl = document.getElementById('vehFormId');
                    if (formIdEl && !formIdEl.value) {
                        this.renderCopyPanel();
                        this.updateRequestorSuggestions();
                    }
                }
            }).catch(() => {});
        }

        bootstrap.Modal.getOrCreateInstance(document.getElementById('vehFormModal')).show();
        if (window.lucide) lucide.createIcons();
    },

    /** Show edit form modal */
    showEdit(id, fromCalendar = false) {
        const item = AppState.vehicleLogs.find(v => v.ID === id);
        if (!item) return;

        this.editFromCalendar = fromCalendar;

        // Close detail modal if open
        const detailModalEl = document.getElementById('detailModal');
        const detailModalInstance = bootstrap.Modal.getInstance(detailModalEl);
        if (detailModalInstance) detailModalInstance.hide();

        // Hide copy UI in Edit mode
        const copyPanel = document.getElementById('vehCopyPanel');
        if (copyPanel) copyPanel.style.display = 'none';
        const copiedBanner = document.getElementById('vehCopiedBanner');
        if (copiedBanner) copiedBanner.style.display = 'none';
        const copyResults = document.getElementById('vehCopySearchResults');
        if (copyResults) copyResults.style.display = 'none';
        const reqSug = document.getElementById('vehRequestorSuggestions');
        if (reqSug) reqSug.style.display = 'none';

        // Populate options with existing car and driver preserved
        this.populateCarAndDriverOptions(item.CarLicense || '', item.Driver || '');

        document.getElementById('vehFormTitle').textContent = 'แก้ไขบันทึกการใช้รถ';
        document.getElementById('vehFormId').value = item.ID;
        // Format date to YYYY-MM-DD for input[type="date"]
        document.getElementById('vehDate').value = Calendar.normalizeDate(item.Date);
        document.getElementById('vehCarLicense').value = item.CarLicense || '';
        document.getElementById('vehPurpose').value = item.Purpose || '';
        document.getElementById('vehDestination').value = item.Destination || '';
        // Handle potential case sensitivity or missing field
        document.getElementById('vehRequestor').value = item.Requestor || item.requestor || '';
        document.getElementById('vehPassengerCount').value = item.PassengerCount || 1;
        // Format time for input[type="time"] - handles ISO strings from Google Sheets
        document.getElementById('vehDepartureTime').value = parseTimeForInput(item.DepartureTime);
        document.getElementById('vehReturnTime').value = parseTimeForInput(item.ReturnTime);

        document.getElementById('vehDriver').value = item.Driver || '';
        const status = item.Status || 'Approved';
        document.getElementById('vehStatus').value = status;
        document.getElementById('vehCancelReason').value = item.CancelReason || '';
        document.getElementById('vehCancelReasonGroup').style.display = status === 'Cancelled' ? 'block' : 'none';
        document.getElementById('vehConflictWarning').style.display = 'none';
        bootstrap.Modal.getOrCreateInstance(document.getElementById('vehFormModal')).show();
        this.checkConflicts();
    },

    /** Save vehicle log (add or update) */
    async save() {
        const id = document.getElementById('vehFormId').value;
        const date = document.getElementById('vehDate').value;
        const carLicense = document.getElementById('vehCarLicense').value.trim();
        const purpose = document.getElementById('vehPurpose').value.trim();
        const destination = document.getElementById('vehDestination').value.trim();
        const requestor = document.getElementById('vehRequestor').value.trim();
        const passengerCount = document.getElementById('vehPassengerCount').value || 1;
        const departureTime = document.getElementById('vehDepartureTime').value;
        const returnTime = document.getElementById('vehReturnTime').value;
        const mileageStart = '';
        const mileageEnd = '';
        const driver = document.getElementById('vehDriver').value.trim();
        const status = document.getElementById('vehStatus').value;
        const sendNotification = document.getElementById('vehSendNotification').checked;

        if (!date || !destination || !requestor || !purpose) {
            showToast('กรุณากรอกข้อมูลที่จำเป็น (วันที่, จุดประสงค์, ปลายทาง, ผู้ขอ)', 'error');
            return;
        }

        const action = id ? 'updateVehicleLog' : 'addVehicleLog';
        const cancelReason = document.getElementById('vehCancelReason').value.trim();
        const payload = { action, date, carLicense, purpose, destination, requestor, passengerCount, departureTime, returnTime, mileageStart, mileageEnd, driver, status, sendNotification, cancelReason };
        if (id) payload.id = id;

        const saveBtn = document.getElementById('btnSaveVeh');
        const origBtnHtml = saveBtn ? saveBtn.innerHTML : '';
        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังบันทึก...';
        }

        try {
            const result = await API.post(payload);

            if (result.success) {
                showToast(result.message, 'success');
                const loadPromise = Calendar.load(); // Start loading immediately
                bootstrap.Modal.getInstance(document.getElementById('vehFormModal')).hide();
                await Promise.all([this.load(), loadPromise]);
                Dashboard.load();
            } else {
                showToast(result.error, 'error');
            }
        } finally {
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = origBtnHtml;
                if (window.lucide) lucide.createIcons();
            }
        }
    },

    /** Apply filter */
    applyFilter() {
        const criteria = FilterUtils.getCriteria('veh');
        let filtered = FilterUtils.filterData(AppState.vehicleLogs, criteria);

        // Apply instant search filter
        const searchInput = document.getElementById('vehSearch');
        if (searchInput) {
            const query = searchInput.value.trim().toLowerCase();
            if (query) {
                filtered = filtered.filter(item => {
                    const purpose = (item.Purpose || '').toLowerCase();
                    const destination = (item.Destination || '').toLowerCase();
                    const requestor = (item.Requestor || item.requestor || '').toLowerCase();
                    const driver = (item.Driver || '').toLowerCase();
                    const license = (item.CarLicense || '').toLowerCase();
                    const status = (item.Status || '').toLowerCase();
                    return purpose.includes(query) ||
                           destination.includes(query) ||
                           requestor.includes(query) ||
                           driver.includes(query) ||
                           license.includes(query) ||
                           status.includes(query);
                });
            }
        }
        this.render(filtered);
    },

    /** Reset filter */
    resetFilter() {
        const searchInput = document.getElementById('vehSearch');
        if (searchInput) searchInput.value = '';
        document.getElementById('vehFilterType').value = 'all';
        FilterUtils.updateInputs('veh');
        this.applyFilter();
    },

    /** Quick update status directly from calendar detail modal (admin only) */
    async quickUpdateStatus(evDataB64, newStatus) {
        let ev;
        try {
            ev = JSON.parse(decodeURIComponent(atob(evDataB64)));
        } catch (e) {
            showToast('ข้อมูลไม่ถูกต้อง', 'error');
            return;
        }

        let cancelReason = '';
        if (newStatus === 'Cancelled') {
            const rawReason = prompt('กรุณาระบุเหตุผลในการยกเลิก (ระบุได้สูงสุด 100 ตัวอักษร):');
            if (rawReason === null) return; // User cancelled prompt — abort without modifying status
            cancelReason = rawReason.trim().slice(0, 100) || 'ไม่ระบุ';
        }

        // Close current detail modal
        const detailModalEl = document.getElementById('detailModal');
        const detailModalInstance = bootstrap.Modal.getInstance(detailModalEl);
        if (detailModalInstance) detailModalInstance.hide();

        // Build payload from calendar event data (no need for AppState.vehicleLogs)
        const payload = {
            action: 'updateVehicleLog',
            id: ev.id,
            date: Calendar.normalizeDate(ev.date),
            carLicense: ev.label || '',
            purpose: ev.purpose || '',
            destination: ev.destination || '',
            requestor: ev.requestor || '',
            passengerCount: ev.passengerCount || 1,
            departureTime: parseTimeForInput(ev.departureTime),
            returnTime: parseTimeForInput(ev.returnTime),
            mileageStart: '',
            mileageEnd: '',
            driver: ev.driver || '',
            status: newStatus,
            cancelReason: cancelReason,
            sendNotification: false
        };

        showToast('กำลังเปลี่ยนสถานะ...', 'info');
        const result = await API.post(payload);

        if (result.success) {
            showToast(`เปลี่ยนสถานะเป็น "${newStatus}" สำเร็จ`, 'success');
            await Promise.all([this.load(), Calendar.load()]);
            Dashboard.load();
        } else {
            showToast(result.error || 'เกิดข้อผิดพลาด', 'error');
        }
    },

    /** Confirm and delete vehicle log */
    async confirmDelete(id) {
        if (!confirm('ต้องการลบบันทึกนี้หรือไม่?')) return;

        const result = await API.post({ action: 'deleteVehicleLog', id });

        if (result.success) {
            showToast(result.message, 'success');
            await Promise.all([this.load(), Calendar.load()]);
            Dashboard.load();
        } else {
            showToast(result.error, 'error');
        }
    },

    /** Check booking conflicts in real-time (both vehicle and driver) */
    checkConflicts() {
        const date = document.getElementById('vehDate').value;
        const carLicense = document.getElementById('vehCarLicense').value;
        const driver = document.getElementById('vehDriver').value;
        const depInput = document.getElementById('vehDepartureTime').value;
        const retInput = document.getElementById('vehReturnTime').value;
        const formId = document.getElementById('vehFormId').value;

        const warningDiv = document.getElementById('vehConflictWarning');
        const warningText = document.getElementById('vehConflictWarningText');
        const drvWarningDiv = document.getElementById('vehDriverConflictWarning');
        const drvAlertBox = document.getElementById('vehDriverConflictAlertBox');
        const drvWarningText = document.getElementById('vehDriverConflictWarningText');

        const toMinutes = (t) => {
            const parsed = parseTimeForInput(t);
            if (!parsed || !parsed.includes(':')) return null;
            const [h, m] = parsed.split(':').map(Number);
            return (isNaN(h) || isNaN(m)) ? null : h * 60 + m;
        };

        const formDepMin = toMinutes(depInput);
        const formRetMin = toMinutes(retInput);
        const isOverlapping = (c) => {
            const cDep = toMinutes(c.DepartureTime);
            const cRet = toMinutes(c.ReturnTime);
            if (formDepMin !== null && formRetMin !== null && cDep !== null && cRet !== null && formDepMin < formRetMin && cDep < cRet) {
                return formDepMin < cRet && cDep < formRetMin;
            }
            return false;
        };

        // 1. Check Vehicle Conflict
        if (!date || !carLicense) {
            if (warningDiv) warningDiv.style.display = 'none';
        } else {
            const carConflicts = AppState.vehicleLogs.filter(v => {
                return Calendar.normalizeDate(v.Date) === date &&
                       v.CarLicense === carLicense &&
                       v.ID !== formId &&
                       v.Status !== 'Cancelled';
            });

            if (carConflicts.length > 0 && warningDiv && warningText) {
                const hasExactOverlap = carConflicts.some(isOverlapping);
                const conflictDetails = carConflicts.map(c => {
                    const dep = formatTime(c.DepartureTime);
                    const ret = formatTime(c.ReturnTime);
                    const req = escapeHtml(c.Requestor || c.requestor || '-');
                    const drv = c.Driver ? ` · คนขับ: ${escapeHtml(c.Driver)}` : '';
                    return `${dep} - ${ret} น. (${req}${drv})`;
                }).join(', ');

                const prefix = hasExactOverlap
                    ? '⚠️ <strong>เวลาชนกัน! รถติดจองในช่วงเวลานี้:</strong>'
                    : '⚠️ <strong>รถมีคิวจองในวันที่เลือก:</strong>';

                warningText.innerHTML = `${prefix} ทะเบียน ${escapeHtml(carLicense)} มีคิวจองเวลา: ${conflictDetails}`;
                warningDiv.style.display = 'block';
            } else if (warningDiv) {
                warningDiv.style.display = 'none';
            }
        }

        // 2. Check Driver Conflict (for rotating drivers across vehicles)
        const nonPersonDrivers = ['ผู้ขอใช้รถขับเอง', 'พนักงานขับรถลา'];
        if (!date || !driver || nonPersonDrivers.includes(driver)) {
            if (drvWarningDiv) drvWarningDiv.style.display = 'none';
        } else {
            const drvConflicts = AppState.vehicleLogs.filter(v => {
                return Calendar.normalizeDate(v.Date) === date &&
                       v.Driver === driver &&
                       v.ID !== formId &&
                       v.Status !== 'Cancelled';
            });

            if (drvConflicts.length > 0 && drvWarningDiv && drvWarningText) {
                const hasExactOverlap = drvConflicts.some(isOverlapping);
                const drvDetails = drvConflicts.map(c => {
                    const dep = formatTime(c.DepartureTime);
                    const ret = formatTime(c.ReturnTime);
                    const plate = escapeHtml(c.CarLicense || 'ไม่ระบุทะเบียน');
                    const req = escapeHtml(c.Requestor || c.requestor || '-');
                    return `${dep} - ${ret} น. ขับรถ <strong>${plate}</strong> (${req})`;
                }).join(', ');

                if (drvAlertBox) {
                    if (hasExactOverlap) {
                        drvAlertBox.style.background = 'var(--accent-danger-subtle)';
                        drvAlertBox.style.color = 'var(--accent-danger)';
                    } else {
                        drvAlertBox.style.background = 'var(--accent-tertiary-subtle)';
                        drvAlertBox.style.color = 'var(--accent-tertiary-text)';
                    }
                }

                const prefix = hasExactOverlap
                    ? '⚠️ <strong>เวลาชนกัน! คนขับติดภารกิจขับรถคันอื่น:</strong>'
                    : '⚠️ <strong>คนขับมีคิวงานในวันที่เลือก (โปรดตรวจสอบเวลาเวียนรถ):</strong>';

                drvWarningText.innerHTML = `${prefix} ${escapeHtml(driver)} มีคิวเวลา: ${drvDetails}`;
                drvWarningDiv.style.display = 'block';
            } else if (drvWarningDiv) {
                drvWarningDiv.style.display = 'none';
            }
        }

        if (window.lucide) lucide.createIcons();
    },

    /** Adjust passenger count using stepper */
    adjustPassenger(amount) {
        const input = document.getElementById('vehPassengerCount');
        if (input) {
            const val = parseInt(input.value) || 1;
            input.value = Math.max(1, val + amount);
        }
    },

    /** Set departure/return time preset */
    setTimePreset(type, time) {
        if (type === 'dep') {
            document.getElementById('vehDepartureTime').value = time;
        } else if (type === 'ret') {
            document.getElementById('vehReturnTime').value = time;
        }
        this.checkConflicts();
    }
};



// ============================================================
// 📅 CALENDAR MODULE
// ============================================================
const Calendar = {
    currentDate: new Date(),
    events: [],
    eventsByDate: new Map(),
    lastOpenedGroup: null, // { dateStr, type }
    _lastLoadPromise: null,

    THAI_MONTHS: [
        'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน',
        'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม',
        'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
    ],
    THAI_DAYS: ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'],

    /** Normalize any date format to YYYY-MM-DD (Bangkok timezone) */
    normalizeDate(dateVal) {
        if (!dateVal) return '';
        const str = String(dateVal);
        // Already YYYY-MM-DD format
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
        // Parse as date and format to Bangkok timezone
        const d = new Date(str);
        if (isNaN(d.getTime())) return str;
        // Convert to Bangkok timezone (UTC+7)
        const bangkok = new Date(d.getTime() + (7 * 60 * 60 * 1000));
        const y = bangkok.getUTCFullYear();
        const m = String(bangkok.getUTCMonth() + 1).padStart(2, '0');
        const day = String(bangkok.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    },

    /** Load data from both modules and render calendar */
    async load() {
        const grid = document.getElementById('calendarGrid');
        grid.innerHTML = '<div style="grid-column: span 7;"><div class="loading-spinner"><div class="spinner-border"></div></div></div>';

        const warningEl = document.getElementById('calendarSyncWarning');
        const warningText = document.getElementById('calendarSyncWarningText');
        if (warningEl) warningEl.style.setProperty('display', 'none', 'important');

        // Fetch both data sources in parallel and store promise
        this._lastLoadPromise = (async () => {
            const [annResult, vehResult] = await Promise.all([
                API.get({ action: 'getAnnouncements' }),
                API.get({ action: 'getVehicleLogs' })
            ]);

            // If BOTH data sources fail completely even after retries
            if (!annResult.success && !vehResult.success) {
                grid.innerHTML = `
                    <div style="grid-column: span 7; padding: 48px 16px; text-align: center;">
                        <div class="empty-state error-state">
                            <i data-lucide="wifi-off" style="width:48px;height:48px;color:var(--accent-danger);"></i>
                            <h5 style="margin-top:14px;font-family:var(--font-heading);font-weight:600;">ไม่สามารถโหลดข้อมูลปฏิทินได้</h5>
                            <p style="color:var(--text-secondary);font-size:var(--text-sm);margin-bottom:16px;">เซิร์ฟเวอร์อาจไม่ตอบสนองชั่วคราว หรือสัญญาณอินเทอร์เน็ตมีปัญหา</p>
                            <button class="btn btn-primary-custom btn-sm" onclick="Calendar.load()">
                                <i data-lucide="rotate-cw" style="width:14px;height:14px;"></i> ลองโหลดใหม่อีกครั้ง
                            </button>
                        </div>
                    </div>
                `;
                if (window.lucide) lucide.createIcons();
                return false;
            }

            // If partial failure occurred, notify user via subtle alert bar
            if (!annResult.success || !vehResult.success) {
                const failedPart = !annResult.success ? 'การปฏิบัติงาน' : 'การขอใช้รถ';
                if (warningEl && warningText) {
                    warningText.textContent = `ไม่สามารถเชื่อมต่อข้อมูล${failedPart}ได้ ข้อมูลในปฏิทินอาจแสดงไม่ครบถ้วน`;
                    warningEl.style.setProperty('display', 'flex', 'important');
                    if (window.lucide) lucide.createIcons();
                }
            } else {
                if (warningEl) warningEl.style.setProperty('display', 'none', 'important');
                ConnectionManager.setSuccess(null, 'เชื่อมต่อเซิร์ฟเวอร์สำเร็จแล้ว');
            }

            this.events = [];

            if (annResult.success && annResult.data) {
                AppState.announcements = annResult.data; // Sync to AppState
                annResult.data.forEach(item => {
                    if (item.Date) {
                        this.events.push({
                            type: 'announcement',
                            date: this.normalizeDate(item.Date),
                            label: item.Title || 'งาน',
                            id: item.ID,
                            detail: item.Detail || '',
                            postedBy: item.PostedBy || '',
                            workGroup: item.WorkGroup || '',
                            time: item.Time || '',
                            timeSuffix: item.TimeSuffix || '',
                            location: item.Location || '',
                            coopParticipation: item.CoopParticipation || ''
                        });
                    }
                });
            }

            if (vehResult.success && vehResult.data) {
                AppState.vehicleLogs = vehResult.data; // Sync to AppState
                vehResult.data.forEach(item => {
                    if (item.Date) {
                        const status = item.Status || '';
                        const isAdmin = AppState.isAdmin();

                        // If Pending, it's a Prebook. Only show to admins.
                        if (status === 'Pending') {
                            if (isAdmin) {
                                this.events.push({
                                    type: 'prebook',
                                    date: this.normalizeDate(item.Date),
                                    label: item.CarLicense || 'รถ',
                                    id: item.ID,
                                    driver: item.Driver || '',
                                    status: 'Pending',
                                    purpose: item.Purpose || '',
                                    destination: item.Destination || '',
                                    requestor: item.Requestor || item.requestor || '',
                                    passengerCount: item.PassengerCount || 1,
                                    departureTime: item.DepartureTime || '',
                                    returnTime: item.ReturnTime || '',
                                    postedBy: item.PostedBy || ''
                                });
                            }
                        } else if (status === 'Approved' || status === 'Completed' || status === 'Cancelled') {
                            // General users see Approved/Completed/Cancelled
                            this.events.push({
                                type: status === 'Cancelled' ? 'cancelled' : 'vehicle',
                                date: this.normalizeDate(item.Date),
                                label: item.CarLicense || 'รถ',
                                id: item.ID,
                                driver: item.Driver || '',
                                status: status,
                                purpose: item.Purpose || '',
                                destination: item.Destination || '',
                                requestor: item.Requestor || item.requestor || '',
                                passengerCount: item.PassengerCount || 1,
                                departureTime: item.DepartureTime || '',
                                returnTime: item.ReturnTime || '',
                                postedBy: item.PostedBy || '',
                                cancelReason: item.CancelReason || ''
                            });
                        }
                    }
                });
            }

            // Pre-index events by date for O(1) lookup in render(), showGroup(), and showDayVehicle()
            this.eventsByDate = new Map();
            for (let i = 0; i < this.events.length; i++) {
                const ev = this.events[i];
                let list = this.eventsByDate.get(ev.date);
                if (!list) {
                    list = [];
                    this.eventsByDate.set(ev.date, list);
                }
                list.push(ev);
            }
            return true;
        })();

        await this._lastLoadPromise;
        this.render();
    },

    /** Render the calendar grid for currentDate month */
    render() {
        const year = this.currentDate.getFullYear();
        const month = this.currentDate.getMonth();
        const today = new Date();

        // Update title (Thai Buddhist Era = +543)
        const thaiYear = year + 543;
        document.getElementById('calendarTitle').textContent =
            `${this.THAI_MONTHS[month]} ${thaiYear}`;

        const firstDay = new Date(year, month, 1).getDay(); // 0=Sun
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const daysInPrevMonth = new Date(year, month, 0).getDate();

        let html = '';

        // Day names header
        this.THAI_DAYS.forEach(d => {
            html += `<div class="calendar-day-name">${d}</div>`;
        });

        // Previous month trailing days
        for (let i = firstDay - 1; i >= 0; i--) {
            const day = daysInPrevMonth - i;
            html += `<div class="calendar-day other-month"><div class="day-number">${day}</div></div>`;
        }

        // Current month days
        for (let d = 1; d <= daysInMonth; d++) {
            const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const isToday = d === today.getDate() && month === today.getMonth() && year === today.getFullYear();
            const dayEvents = this.eventsByDate.get(dateStr) || [];

            const newsEvents = dayEvents.filter(e => e.type === 'announcement');
            const vehicleEvents = dayEvents.filter(e => e.type === 'vehicle');
            const prebookEvents = dayEvents.filter(e => e.type === 'prebook');
            const cancelledEvents = dayEvents.filter(e => e.type === 'cancelled');

            let dotsHtml = '<div class="calendar-event-dots">';
            let countsHtml = '';

            if (newsEvents.length > 0) {
                for (let i = 0; i < Math.min(newsEvents.length, 3); i++) {
                    dotsHtml += `<span class="calendar-event-dot announcement" onclick="Calendar.showGroup('${dateStr}', 'announcement')" title="การปฏิบัติงาน (${newsEvents.length} รายการ)"></span>`;
                }
                if (newsEvents.length > 3) {
                    countsHtml += `<span class="calendar-event-count announcement" onclick="Calendar.showGroup('${dateStr}', 'announcement')" title="การปฏิบัติงานทั้งหมด ${newsEvents.length} รายการ">+${newsEvents.length - 3}</span>`;
                }
            }
            if (vehicleEvents.length > 0) {
                for (let i = 0; i < Math.min(vehicleEvents.length, 3); i++) {
                    dotsHtml += `<span class="calendar-event-dot vehicle" onclick="Calendar.showGroup('${dateStr}', 'vehicle')" title="บันทึกการใช้รถ (${vehicleEvents.length} รายการ)"></span>`;
                }
                if (vehicleEvents.length > 3) {
                    countsHtml += `<span class="calendar-event-count vehicle" onclick="Calendar.showGroup('${dateStr}', 'vehicle')" title="บันทึกการใช้รถทั้งหมด ${vehicleEvents.length} รายการ">+${vehicleEvents.length - 3}</span>`;
                }
            }
            if (prebookEvents.length > 0) {
                for (let i = 0; i < Math.min(prebookEvents.length, 2); i++) {
                    dotsHtml += `<span class="calendar-event-dot prebook" onclick="Calendar.showGroup('${dateStr}', 'prebook')" title="Prebook (รอนุมัติ)"></span>`;
                }
            }
            if (cancelledEvents.length > 0) {
                for (let i = 0; i < Math.min(cancelledEvents.length, 2); i++) {
                    dotsHtml += `<span class="calendar-event-dot cancelled" onclick="Calendar.showGroup('${dateStr}', 'cancelled')" title="รายการที่ยกเลิก"></span>`;
                }
            }
            dotsHtml += '</div>';

            html += `<div class="calendar-day${isToday ? ' today' : ''}" onclick="Calendar.showDayVehicle('${dateStr}')" style="cursor:pointer;">
                <div class="day-number">${d}</div>
                ${dotsHtml}
                ${countsHtml}
            </div>`;
        }

        // Next month leading days (fill to complete grid)
        const totalCells = firstDay + daysInMonth;
        const remaining = totalCells % 7 === 0 ? 0 : 7 - (totalCells % 7);
        for (let i = 1; i <= remaining; i++) {
            html += `<div class="calendar-day other-month"><div class="day-number">${i}</div></div>`;
        }

        document.getElementById('calendarGrid').innerHTML = html;
    },

    /** Animate calendar grid on month switch */
    animateGrid(cls) {
        const grid = document.getElementById('calendarGrid');
        if (!grid) return;
        grid.classList.remove('swipe-prev', 'swipe-next');
        void grid.offsetWidth; // trigger reflow
        grid.classList.add(cls);
    },

    /** Navigate to previous month */
    prev() {
        this.currentDate.setMonth(this.currentDate.getMonth() - 1);
        this.render();
        this.animateGrid('swipe-prev');
    },

    /** Navigate to next month */
    next() {
        this.currentDate.setMonth(this.currentDate.getMonth() + 1);
        this.render();
        this.animateGrid('swipe-next');
    },

    /** Go back to today */
    goToday() {
        this.currentDate = new Date();
        this.render();
    },

    /** Show event detail in modal */
    showEvent(e, type, id) {
        this.showGroup(this.currentDate.toISOString().split('T')[0], type);
    },


    /** Show grouped events in modal */
    showGroup(dateStr, type) {
        // Prevent bubbling if called from onclick directly
        if (typeof event !== 'undefined' && event) event.stopPropagation();

        this.lastOpenedGroup = { dateStr, type };

        let typeName = 'การปฏิบัติงาน';
        if (type === 'vehicle') typeName = 'บันทึกการใช้รถ';
        if (type === 'prebook') typeName = 'Prebook (รอนุมัติ)';
        if (type === 'cancelled') typeName = 'รายการที่ยกเลิก';

        // Format dateStr (YYYY-MM-DD) to Thai date
        const [yyyy, mm, dd] = dateStr.split('-');
        const thaiYear = parseInt(yyyy) + 543;
        const thaiMonth = Calendar.THAI_MONTHS[parseInt(mm) - 1];
        const thaiDate = `วันที่ ${parseInt(dd)} ${thaiMonth} ${thaiYear}`;

        const modalTitle = `${thaiDate} - ${typeName}`;

        // O(1) lookup by date, then filter only that day's events
        const dayEvents = this.eventsByDate.get(dateStr) || [];
        const groupEvents = dayEvents.filter(ev => ev.type === type);

        const modalEl = document.getElementById('detailModal');
        const modalDialog = modalEl.querySelector('.modal-dialog');
        const modalBody = document.getElementById('detailModalBody');

        if (type === 'announcement') {
            modalEl.classList.remove('vehicle-modal');
            if (modalDialog) {
                modalDialog.classList.remove('modal-xl');
                modalDialog.classList.add('modal-lg');
            }

            let html = '<div class="list-group list-group-flush">';
            if (groupEvents.length === 0) {
                html += '<div class="p-3 text-center" style="color:var(--text-tertiary)">ไม่พบข้อมูล</div>';
            } else {
                groupEvents.forEach(ev => {
                    // Format time display
                    let timeDisplay = '-';
                    if (ev.time) {
                        timeDisplay = formatTime(ev.time);
                        if (ev.timeSuffix) timeDisplay += ' ' + escapeHtml(ev.timeSuffix);
                    }

                    html += `
                        <div class="list-group-item bg-transparent border-bottom">
                            <h6 class="mb-1" style="color:var(--accent-primary)">${escapeHtml(ev.label)}</h6>
                            <p class="mb-1 small" style="color: var(--color-ann-time, var(--text-secondary)) !important;"><i data-lucide="clock" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> เวลา: ${timeDisplay}</p>
                            <p class="mb-1 small" style="color: var(--color-ann-location, var(--text-secondary)) !important;"><i data-lucide="map-pin" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> สถานที่: ${escapeHtml(ev.location || '-')}</p>
                            <p class="mb-1 small" style="color: var(--color-ann-coop, var(--text-secondary)) !important;"><i data-lucide="users" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> สหกรณ์จังหวัดระยอง: ${escapeHtml(ev.coopParticipation || '-')}</p>
                            <p class="mb-1 small" style="color: var(--color-ann-group, var(--text-secondary)) !important;"><i data-lucide="layers" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> กลุ่มงาน: ${escapeHtml(ev.workGroup || '-')}</p>
                            <p class="mb-1 small" style="color: var(--color-ann-detail, var(--text-secondary)) !important;"><i data-lucide="file-text" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> รายละเอียด: ${escapeHtml(ev.detail || '-')}</p>
                            <hr style="border-color: var(--border-light); margin: 8px 0;">
                            <small class="d-block text-end fst-italic" style="font-size:0.7em;color:var(--text-tertiary)"><i data-lucide="user" style="width:10px;height:10px;display:inline;vertical-align:middle;" class="me-1"></i> ผู้สร้างโพสนี้: ${escapeHtml(ev.postedBy)}</small>
                        </div>
                    `;
                });
            }
            html += '</div>';

            document.getElementById('detailModalTitle').textContent = modalTitle;
            modalBody.innerHTML = html;
        } else {
            modalEl.classList.add('vehicle-modal');
            if (modalDialog) {
                modalDialog.classList.remove('modal-lg');
                modalDialog.classList.add('modal-xl');
            }

            const isAdminView = AppState.isAdmin();
            let html = '';
            if (groupEvents.length === 0) {
                html += '<div class="p-4 text-center" style="color:var(--text-tertiary)">ไม่พบข้อมูล</div>';
            } else {
                const gridClass = groupEvents.length === 1 ? 'vehicle-modal-grid single-item' : 'vehicle-modal-grid';
                html = `<div class="${gridClass}">`;
                groupEvents.forEach(ev => {
                    html += Calendar.renderVehicleCard(ev, isAdminView);
                });
                html += '</div>';
            }

            document.getElementById('detailModalTitle').textContent = modalTitle;
            modalBody.innerHTML = html;
        }

        // Convert icons strictly inside modalBody BEFORE showing modal to prevent mid-animation reflow/lag
        renderLucideIcons(modalBody);
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    },

    /** Helper to render a vehicle card in 2-column grid */
    renderVehicleCard(ev, isAdminView) {
        const currentStatus = ev.status || '';
        const statusBadgeClass = currentStatus.toLowerCase() === 'pending' ? 'prebook' : currentStatus.toLowerCase();
        const statusLabel = currentStatus === 'Pending' ? 'Prebook (รอดำเนินการ)' : escapeHtml(currentStatus);

        const allStatuses = [
            { value: 'Pending',   label: 'Pending (รอดำเนินการ)',  cls: 'btn-warning' },
            { value: 'Approved',  label: 'Approved (อนุมัติ)',     cls: 'btn-success' },
            { value: 'Completed', label: 'Completed (เสร็จสิ้น)', cls: 'btn-info' },
            { value: 'Cancelled', label: 'Cancelled (ยกเลิก)',     cls: 'btn-danger' },
        ];

        let quickStatusHtml = '';
        if (isAdminView) {
            const evData = {
                id: ev.id,
                date: ev.date,
                label: ev.label,
                purpose: ev.purpose,
                destination: ev.destination,
                requestor: ev.requestor,
                passengerCount: ev.passengerCount,
                departureTime: ev.departureTime,
                returnTime: ev.returnTime,
                driver: ev.driver
            };
            const evB64 = btoa(encodeURIComponent(JSON.stringify(evData)));
            
            const items = allStatuses
                .filter(s => s.value !== currentStatus)
                .map(s => `<li><button class="dropdown-item d-flex align-items-center gap-2 py-2" onclick="VehicleLogs.quickUpdateStatus('${evB64}', '${s.value}')"><span class="status-indicator-dot bg-${s.value.toLowerCase()}"></span>${s.label}</button></li>`)
                .join('');

            quickStatusHtml = `
                <div class="mt-2 d-flex align-items-center justify-content-between gap-2 flex-wrap">
                    <div class="d-flex align-items-center gap-2">
                        <small style="font-size:0.72em;color:var(--text-tertiary)"><i data-lucide="refresh-cw" style="width:10px;height:10px;display:inline;vertical-align:middle;" class="me-1"></i>เปลี่ยนสถานะ:</small>
                        <div class="dropdown">
                            <button class="btn btn-outline-custom btn-sm dropdown-toggle px-3" type="button" data-bs-toggle="dropdown" aria-expanded="false" style="font-size:0.75em; padding: 3px 12px; border-radius: 20px;">
                                เลือกเพื่อเปลี่ยนสถานะ
                            </button>
                            <ul class="dropdown-menu shadow-sm border-0 mt-1" style="font-size:0.85em; border-radius: 12px; overflow: hidden;">
                                ${items}
                            </ul>
                        </div>
                    </div>
                    <div class="d-flex align-items-center gap-1">
                        <button class="btn btn-outline-custom btn-sm px-2 d-flex align-items-center gap-1" onclick="VehicleLogs.showDuplicate('${escapeHtml(ev.id)}')" title="คัดลอกไปสร้างรายการใหม่" style="font-size:0.75em; padding: 3px 10px; border-radius: 20px;">
                            <i data-lucide="copy" style="width:12px;height:12px;"></i> คัดลอก
                        </button>
                        <button class="btn btn-primary btn-sm px-3 d-flex align-items-center gap-1" onclick="VehicleLogs.showEdit('${escapeHtml(ev.id)}', true)" style="font-size:0.75em; padding: 3px 12px; border-radius: 20px;">
                            <i data-lucide="pencil" style="width:12px;height:12px;"></i> แก้ไข
                        </button>
                    </div>
                </div>`;
        }

        return `
            <div class="vehicle-modal-card">
                <div>
                    <div class="d-flex justify-content-between align-items-start mb-2 gap-2">
                        <h6 class="vehicle-card-title mb-0">
                            🚗 เลขทะเบียน : ${escapeHtml(ev.label)} 
                            <span class="vehicle-card-driver ${ev.driver === 'พนักงานขับรถลา' ? 'driver-absent' : ''}" style="${ev.driver === 'พนักงานขับรถลา' ? '' : 'color:var(--text-tertiary);'}">
                                (พนักงานขับรถ : ${escapeHtml(ev.driver || '-')})
                            </span>
                        </h6>
                        <span class="badge-status badge-${statusBadgeClass} flex-shrink-0">${statusLabel}</span>
                    </div>
                    <div class="vehicle-card-body">
                        <p class="mb-1 small" style="color: var(--color-veh-requestor, var(--text-secondary)) !important;">
                            <i data-lucide="user" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> ผู้ขอใช้รถ : ${escapeHtml(ev.requestor || '-')} 
                            <span class="ms-2"><i data-lucide="users" style="width:12px;height:12px;display:inline;vertical-align:middle;"></i> ${escapeHtml(ev.passengerCount || 1)} คน</span>
                        </p>
                        <div class="d-flex flex-wrap gap-3 mb-1 small">
                            <span style="color: var(--color-veh-departure, var(--text-secondary)) !important;">
                                <i data-lucide="clock" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> เวลาไป : ${formatTime(ev.departureTime)}
                            </span>
                            <span style="color: var(--color-veh-return, var(--text-secondary)) !important;">
                                <i data-lucide="clock" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> เวลากลับ : ${formatTime(ev.returnTime)}
                            </span>
                        </div>
                        <p class="mb-1 small" style="color: var(--color-veh-destination, var(--text-secondary)) !important;">
                            <i data-lucide="map-pin" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> สถานที่ : ${escapeHtml(ev.destination || '-')}</p>
                        <p class="mb-0 small" style="color: var(--color-veh-purpose, var(--text-secondary)) !important;">
                            <i data-lucide="target" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> เพื่อ : ${escapeHtml(ev.purpose || '-')}</p>
                        ${ev.status === 'Cancelled' ? `<p class="mt-2 mb-0 p-2 rounded small" style="background: var(--accent-danger-subtle); border-left: 3px solid var(--accent-danger); color: var(--accent-danger);"><i data-lucide="x-circle" style="width:12px;height:12px;display:inline;vertical-align:middle;" class="me-1"></i> <strong>เหตุผลที่ยกเลิก:</strong> ${escapeHtml(ev.cancelReason || 'ไม่ระบุ')}</p>` : ''}
                    </div>
                </div>
                <div class="vehicle-card-bottom">
                    ${quickStatusHtml}
                    <div class="vehicle-card-footer d-flex justify-content-end align-items-center">
                        <small class="fst-italic" style="font-size:0.72em;color:var(--text-tertiary)">
                            <i data-lucide="user" style="width:10px;height:10px;display:inline;vertical-align:middle;" class="me-1"></i> ผู้สร้างโพสนี้: ${escapeHtml(ev.postedBy || '-')}
                        </small>
                    </div>
                </div>
            </div>
        `;
    },

    /** Show all vehicle-related events for a day in modal */
    showDayVehicle(dateStr) {
        if (typeof event !== 'undefined' && event) event.stopPropagation();

        this.lastOpenedGroup = { dateStr, type: 'vehicleDay' };

        const [yyyy, mm, dd] = dateStr.split('-');
        const thaiYear = parseInt(yyyy) + 543;
        const thaiMonth = Calendar.THAI_MONTHS[parseInt(mm) - 1];
        const thaiDate = `วันที่ ${parseInt(dd)} ${thaiMonth} ${thaiYear}`;

        const modalTitle = `${thaiDate} - บันทึกการใช้รถ`;

        const vehicleTypes = ['vehicle', 'prebook', 'cancelled'];
        const dayEvents = this.eventsByDate.get(dateStr) || [];
        const groupEvents = dayEvents.filter(ev => vehicleTypes.includes(ev.type));

        const modalEl = document.getElementById('detailModal');
        const modalDialog = modalEl.querySelector('.modal-dialog');
        const modalBody = document.getElementById('detailModalBody');
        modalEl.classList.add('vehicle-modal');
        if (modalDialog) {
            modalDialog.classList.remove('modal-lg');
            modalDialog.classList.add('modal-xl');
        }

        const isAdminView = AppState.isAdmin();
        let html = '';
        if (groupEvents.length === 0) {
            html += '<div class="p-4 text-center" style="color:var(--text-tertiary)">ไม่มีบันทึกการใช้รถในวันนี้</div>';
        } else {
            const gridClass = groupEvents.length === 1 ? 'vehicle-modal-grid single-item' : 'vehicle-modal-grid';
            html = `<div class="${gridClass}">`;
            groupEvents.forEach(ev => {
                html += Calendar.renderVehicleCard(ev, isAdminView);
            });
            html += '</div>';
        }

        document.getElementById('detailModalTitle').textContent = modalTitle;
        modalBody.innerHTML = html;

        // Convert icons strictly inside modalBody BEFORE showing modal to prevent mid-animation reflow/lag
        renderLucideIcons(modalBody);
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
};

// ============================================================
// 📁 FILE UPLOAD HELPER
// ============================================================

/**
 * Upload a File via Base64 to GAS → Google Drive
 * @param {File} file
 * @returns {Promise<Object>}
 */
async function uploadFile(file) {
    // Check file size (max 10MB)
    if (file.size > 10 * 1024 * 1024) {
        return { success: false, error: 'ไฟล์ต้องมีขนาดไม่เกิน 10 MB' };
    }

    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = async function () {
            // Extract base64 data (remove "data:...;base64," prefix)
            const base64Data = reader.result.split(',')[1];
            const result = await API.post({
                action: 'uploadFile',
                fileName: file.name,
                mimeType: file.type,
                base64Data: base64Data
            });
            resolve(result);
        };
        reader.onerror = () => resolve({ success: false, error: 'อ่านไฟล์ล้มเหลว' });
        reader.readAsDataURL(file);
    });
}

// ============================================================
// 🎨 UI HELPERS
// ============================================================

// ============================================================
// 🎨 UI HELPERS
// ============================================================

/** Show app section and update UI based on auth state */
function showApp() {
    document.getElementById('appSection').style.display = 'block';

    const user = AppState.user;
    const authLink = document.getElementById('authMenuLink');

    if (user) {
        document.getElementById('userDisplayName').textContent = user.name;
        document.getElementById('userDisplayRole').textContent = user.role;
        document.getElementById('userAvatar').textContent = (user.name || 'U').charAt(0);
        document.getElementById('userAvatar').style.fontSize = '14px';

        // Sync Mobile Native Profile Sheet
        const sheetName = document.getElementById('mobileSheetUserName');
        const sheetRole = document.getElementById('mobileSheetUserRole');
        const sheetAvatar = document.getElementById('mobileSheetAvatar');
        const sheetAuthBtn = document.getElementById('mobileSheetAuthBtn');
        if (sheetName) sheetName.textContent = user.name;
        if (sheetRole) sheetRole.textContent = user.role;
        if (sheetAvatar) sheetAvatar.textContent = (user.name || 'U').charAt(0);
        if (sheetAuthBtn) {
            sheetAuthBtn.classList.add('is-logout');
            sheetAuthBtn.innerHTML = '<i data-lucide="log-out" style="width:18px;height:18px;"></i><span>ออกจากระบบ</span>';
        }

        // Auth button -> Logout
        authLink.className = 'btn-ghost';
        authLink.innerHTML = '<i data-lucide="log-out" style="width:16px;height:16px;"></i><span class="d-none d-md-inline">ออกจากระบบ</span>';

        document.querySelectorAll('.guest-only').forEach(el => {
            el.style.setProperty('display', 'none', 'important');
        });

        document.querySelectorAll('.admin-only').forEach(el => {
            if (AppState.isAdmin()) {
                const tag = el.tagName.toLowerCase();
                const isInline = (tag === 'span' || tag === 'a' || tag === 'button');
                el.style.setProperty('display', isInline ? 'inline-flex' : 'flex', 'important');
            } else {
                el.style.setProperty('display', 'none', 'important');
            }
        });

        document.querySelectorAll('.superadmin-only').forEach(el => {
            if (AppState.isSuperAdmin()) {
                el.style.setProperty('display', 'flex', 'important');
            } else {
                el.style.setProperty('display', 'none', 'important');
            }
        });

        document.querySelectorAll('.auth-only').forEach(el => {
            el.style.setProperty('display', 'flex', 'important');
        });

        const settingsMenu = document.getElementById('settingsMenuLink');
        if (settingsMenu) {
            if (AppState.isAdmin()) {
                settingsMenu.classList.remove('d-none');
            } else {
                settingsMenu.classList.add('d-none');
            }
        }

    } else {
        document.getElementById('userDisplayName').textContent = 'ผู้เยี่ยมชม';
        document.getElementById('userDisplayRole').textContent = 'บุคคลทั่วไป';
        document.getElementById('userAvatar').innerHTML = '<i data-lucide="user" style="width:16px;height:16px;"></i>';
        document.getElementById('userAvatar').style.fontSize = '';

        // Sync Mobile Native Profile Sheet for Guest
        const sheetName = document.getElementById('mobileSheetUserName');
        const sheetRole = document.getElementById('mobileSheetUserRole');
        const sheetAvatar = document.getElementById('mobileSheetAvatar');
        const sheetAuthBtn = document.getElementById('mobileSheetAuthBtn');
        if (sheetName) sheetName.textContent = 'ผู้เยี่ยมชม';
        if (sheetRole) sheetRole.textContent = 'บุคคลทั่วไป';
        if (sheetAvatar) sheetAvatar.innerHTML = '<i data-lucide="user" style="width:18px;height:18px;"></i>';
        if (sheetAuthBtn) {
            sheetAuthBtn.classList.remove('is-logout');
            sheetAuthBtn.innerHTML = '<i data-lucide="log-in" style="width:18px;height:18px;"></i><span>เข้าสู่ระบบเจ้าหน้าที่</span>';
        }

        authLink.className = 'btn-ghost';
        authLink.innerHTML = '<i data-lucide="log-in" style="width:16px;height:16px;"></i><span class="d-none d-md-inline">เข้าสู่ระบบ</span>';

        document.querySelectorAll('.guest-only').forEach(el => {
            el.style.setProperty('display', 'flex', 'important');
        });
        document.querySelectorAll('.admin-only').forEach(el => {
            el.style.setProperty('display', 'none', 'important');
        });
        document.querySelectorAll('.superadmin-only').forEach(el => {
            el.style.setProperty('display', 'none', 'important');
        });
        document.querySelectorAll('.auth-only').forEach(el => {
            el.style.setProperty('display', 'none', 'important');
        });

        const settingsMenu = document.getElementById('settingsMenuLink');
        if (settingsMenu) settingsMenu.classList.add('d-none');
    }

    // Re-init icons after DOM update
    setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 50);

    const activePage = document.querySelector('.page-section.active-page');
    if (activePage) {
        const pageId = activePage.id.replace('page-', '');
        if (pageId === 'announcements') Announcements.render(AppState.announcements);
        if (pageId === 'vehicles') VehicleLogs.render(AppState.vehicleLogs);
        if (pageId === 'calendar') Calendar.load();
        if (pageId === 'logs') SystemLogs.load();
        if (pageId === 'users') UserManager.load();
        if (pageId === 'dashboard') Dashboard.load();
    } else {
        navigateTo('calendar');
    }
}

/** Navigate between pages */
function navigateTo(page) {
    // Update nav links (desktop topbar, mobile bottom tab bar, and mobile sheet)
    document.querySelectorAll('.topbar-nav-item, .mobile-tab-item').forEach(el => el.classList.remove('active'));
    const activeLinks = document.querySelectorAll(`[data-page="${page}"]`);
    activeLinks.forEach(el => el.classList.add('active'));

    // Highlight "เมนู" tab when viewing secondary superadmin pages on mobile
    if (page === 'logs' || page === 'users') {
        const moreTab = document.getElementById('mobileMoreTabBtn');
        if (moreTab) moreTab.classList.add('active');
    }

    // Show target page
    document.querySelectorAll('.page-section').forEach(el => el.classList.remove('active-page'));
    const targetPage = document.getElementById(`page-${page}`);
    if (targetPage) targetPage.classList.add('active-page');

    // Scroll cleanly to top on tab switch (Native App behavior)
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });

    // Load data for the page
    switch (page) {
        case 'calendar':
            Calendar.load();
            break;
        case 'announcements':
            Announcements.load();
            break;
        case 'vehicles':
            VehicleLogs.load();
            break;
        case 'logs':
            SystemLogs.load();
            break;
        case 'users':
            UserManager.load();
            break;
        case 'dashboard':
            Dashboard.load();
            break;
    }

    // Close mobile nav sheet
    closeMobileNav();
}

/** Toggle mobile navigation bottom sheet */
function toggleMobileNav() {
    const mobileNav = document.getElementById('mobileNav');
    const backdrop = document.getElementById('mobileNavBackdrop');
    if (!mobileNav) return;

    const willOpen = !mobileNav.classList.contains('show');
    if (willOpen) {
        mobileNav.style.transform = '';
        mobileNav.classList.add('show');
        if (backdrop) backdrop.classList.add('show');
        document.body.style.overflow = 'hidden';
    } else {
        closeMobileNav();
    }
}

/** Explicitly close mobile navigation bottom sheet */
function closeMobileNav() {
    const mobileNav = document.getElementById('mobileNav');
    const backdrop = document.getElementById('mobileNavBackdrop');
    if (mobileNav) {
        mobileNav.classList.remove('show');
        mobileNav.style.transform = '';
    }
    if (backdrop) backdrop.classList.remove('show');
    if (!document.querySelector('.modal.show')) {
        document.body.style.overflow = '';
    }
}

/** Show toast notification */
function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const iconMap = {
        success: 'check-circle',
        error: 'alert-circle',
        warning: 'alert-triangle',
        info: 'info'
    };
    const toast = document.createElement('div');
    toast.className = `toast-custom ${type}`;
    toast.innerHTML = `<i data-lucide="${iconMap[type] || iconMap.info}" style="width:18px;height:18px;flex-shrink:0;"></i><span>${message}</span>`;
    container.appendChild(toast);
    setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 10);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(40px)';
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}

/** Refresh currently active view */
async function refreshCurrentView() {
    const activePage = document.querySelector('.page-section.active-page');
    const pageId = activePage ? activePage.id.replace('page-', '') : 'calendar';

    // Also re-fetch settings if not loaded
    if (!Settings.data || !Settings.data.calendarMinWidth) {
        Settings.load().catch(() => {});
    }

    switch (pageId) {
        case 'calendar':
            return await Calendar.load();
        case 'announcements':
            return await Announcements.load();
        case 'vehicles':
            return await VehicleLogs.load();
        case 'dashboard':
            return await Dashboard.load();
        case 'logs':
            return await SystemLogs.load();
        case 'users':
            return await UserManager.load();
        default:
            return await Calendar.load();
    }
}

/** Error state HTML with retry button */
function errorHTML(message, retryAction = 'refreshCurrentView()') {
    setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 10);
    return `
        <div class="empty-state error-state">
            <i data-lucide="alert-circle" style="width:44px;height:44px;color:var(--accent-danger);"></i>
            <p style="margin:10px 0 12px;font-weight:500;color:var(--text-primary);">${escapeHtml(message)}</p>
            <button class="btn btn-outline-custom btn-sm" onclick="${retryAction}">
                <i data-lucide="rotate-cw" style="width:14px;height:14px;"></i> ลองใหม่อีกครั้ง
            </button>
        </div>
    `;
}

/** Error table row HTML with retry button */
function errorTableHTML(colSpan, message, retryAction = 'refreshCurrentView()') {
    setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 10);
    return `
        <tr>
            <td colspan="${colSpan}">
                <div class="empty-state error-state" style="padding: 24px 16px;">
                    <i data-lucide="alert-circle" style="width:36px;height:36px;color:var(--accent-danger);"></i>
                    <p style="margin:8px 0 10px;font-weight:500;font-size:var(--text-sm);">${escapeHtml(message)}</p>
                    <button class="btn btn-outline-custom btn-sm" onclick="${retryAction}">
                        <i data-lucide="rotate-cw" style="width:13px;height:13px;"></i> ลองใหม่อีกครั้ง
                    </button>
                </div>
            </td>
        </tr>
    `;
}

/** Animate counter from 0 to target */
function animateCounter(elementId, target) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.textContent = (target || 0).toLocaleString();
}

/** Loading HTML */
function loadingHTML() {
    return `<tr><td colspan="10"><div class="loading-spinner"><div class="spinner-border"></div></div></td></tr>`;
}

/** Empty state HTML */
function emptyHTML(message) {
    return `<div class="empty-state"><i data-lucide="inbox" style="width:48px;height:48px;"></i><p>${message}</p></div>`;
}

/** Render Lucide icons scoped to a container when provided to avoid full-document DOM scans */
function renderLucideIcons(rootEl = null) {
    if (!window.lucide) return;
    if (rootEl) {
        try {
            window.lucide.createIcons({ icons: window.lucide.icons, root: rootEl });
            return;
        } catch (e) {
            // Fallback if Lucide build does not support root option
        }
    }
    window.lucide.createIcons();
}

/** Escape HTML special characters */
function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Truncate string */
function truncate(str, length) {
    if (!str) return '';
    return str.length > length ? str.slice(0, length) + '...' : str;
}

/** Format number */
function formatNumber(n) {
    if (n === '' || n === undefined || n === null) return '-';
    return Number(n).toLocaleString();
}

/** Format date to Thai format (d MMM yyyy) */
function formatThaiDate(dateVal) {
    if (!dateVal) return '-';

    // Thai Short Months
    const months = [
        'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.',
        'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.',
        'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
    ];

    // Normalize to YYYY-MM-DD
    const dateStr = Calendar.normalizeDate(dateVal);
    if (!dateStr) return '-';

    const [y, m, d] = dateStr.split('-').map(Number);
    const thaiYear = y + 543;

    return `${d} ${months[m - 1]} ${thaiYear}`;
}

/** 
 * Parse time value for input[type="time"] (returns '' instead of '-' for empty)
 * Handles ISO strings from Google Sheets (1899-12-30T01:30:00.000Z) and HH:mm:ss
 */
function parseTimeForInput(timeVal) {
    if (!timeVal) return '';

    const str = String(timeVal);

    // If it's a full ISO date string (like 1899-12-30T...)
    if (str.includes('T')) {
        const d = new Date(str);
        if (isNaN(d.getTime())) return '';
        const hours = String(d.getHours()).padStart(2, '0');
        const minutes = String(d.getMinutes()).padStart(2, '0');
        return `${hours}:${minutes}`;
    }

    // If it's already HH:mm or HH:mm:ss
    if (str.includes(':')) {
        return str.substring(0, 5);
    }

    try {
        // If it's a full ISO string or Date object
        const d = new Date(timeVal);
        // Check if valid date and not just "12:00" string treated as date (which might be invalid or epoch)
        // Actually, if it's "HH:mm", new Date("HH:mm") is "Invalid Date" in most browsers
        if (!isNaN(d.getTime()) && String(timeVal).includes('T')) {
            const h = String(d.getHours()).padStart(2, '0');
            const m = String(d.getMinutes()).padStart(2, '0');
            return `${h}:${m}`;
        }
    } catch (e) { }

    // Fallback for simple string HH:mm or HH:mm:ss
    const s = String(timeVal);
    if (s.includes(':')) {
        const parts = s.split(':');
        // ensure padded
        const h = parts[0].padStart(2, '0');
        const m = parts[1].padStart(2, '0');
        return `${h}:${m}`;
    }
    return '';
}

/**
 * Format time for display (e.g. 13:30)
 */
function formatTime(timeVal) {
    if (!timeVal) return '-';

    // If it's a full date string (like 1899-12-30T...)
    if (String(timeVal).includes('T')) {
        const d = new Date(timeVal);
        if (isNaN(d.getTime())) return '-';
        // Adjust for timezone if needed, or just take UTC hours/min if coming from sheet as formatted
        // Google Sheets often sends 1899-12-30T... for time-only cells adjusted to script timezone
        // Let's assume the time part is correct in local time if standard string, 
        // or just parse simple HH:mm if it fits
        const hours = String(d.getHours()).padStart(2, '0');
        const minutes = String(d.getMinutes()).padStart(2, '0');
        return `${hours}:${minutes}`;
    }

    // If it's already HH:mm:ss
    if (String(timeVal).includes(':')) {
        return String(timeVal).substring(0, 5);
    }

    return timeVal;
}

// ============================================================
// 🌓 THEME MODULE
// ============================================================
const ThemeModule = {
    init() {
        const savedTheme = localStorage.getItem('oms-theme');
        // Default to 'light' if not saved
        if (savedTheme === 'dark') {
            this.apply('dark');
        } else {
            this.apply('light');
        }
    },

    toggle() {
        const current = document.documentElement.getAttribute('data-theme');
        const target = current === 'dark' ? 'light' : 'dark';
        this.apply(target);
        
        // If Dashboard is currently visible, reload to update Chart.js colors
        const activePage = document.querySelector('.page-section.active-page');
        if (activePage && activePage.id === 'page-dashboard') {
            Dashboard.load();
        }
    },

    apply(theme) {
        const isDark = theme === 'dark';
        if (isDark) {
            document.documentElement.setAttribute('data-theme', 'dark');
        } else {
            document.documentElement.removeAttribute('data-theme');
        }
        
        // Save to localStorage
        localStorage.setItem('oms-theme', theme);

        // Sync PWA status-bar / browser theme-color for seamless Native App top bar
        const metaTheme = document.getElementById('metaThemeColor');
        if (metaTheme) metaTheme.setAttribute('content', isDark ? '#16161a' : '#f6f4ef');

        const metaAppleBar = document.getElementById('metaAppleStatusBar');
        if (metaAppleBar) metaAppleBar.setAttribute('content', isDark ? 'black-translucent' : 'default');

        // Sync Mobile Sheet Theme Badge
        const sheetBadge = document.getElementById('mobileSheetThemeBadge');
        if (sheetBadge) sheetBadge.textContent = isDark ? 'มืด' : 'สว่าง';

        // Update toggle button icon
        const btn = document.getElementById('themeToggleBtn');
        if (btn) {
            btn.innerHTML = `<i data-lucide="${isDark ? 'sun' : 'moon'}" style="width:16px;height:16px;" id="themeToggleIcon"></i>`;
            btn.title = isDark ? 'เปลี่ยนเป็นโหมดสว่าง (Light Mode)' : 'เปลี่ยนเป็นโหมดมืด (Dark Mode)';
            if (window.lucide) {
                lucide.createIcons();
            }
        }
    }
};

/** Global toggle theme function */
function toggleTheme() {
    ThemeModule.toggle();
}

// ============================================================
// 📊 DASHBOARD MODULE
// ============================================================
const Dashboard = {
    charts: {},
    chartFont: "'Inter', 'Noto Sans Thai', sans-serif",

    getCSSVar(name) {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#000000';
    },

    async load(forceRefresh = false) {
        if (!AppState.isAdmin()) return;

        const refreshBtn = document.getElementById('dashRefreshBtn');
        const origBtnHtml = refreshBtn ? refreshBtn.innerHTML : '';

        const needsInitialFetch = (!AppState.announcements || AppState.announcements.length === 0) &&
                                  (!AppState.vehicleLogs || AppState.vehicleLogs.length === 0);

        if (forceRefresh || needsInitialFetch) {
            if (refreshBtn && forceRefresh) {
                refreshBtn.disabled = true;
                refreshBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> กำลังโหลด...';
            }
            try {
                const [annRes, vehRes] = await Promise.all([
                    API.get({ action: 'getAnnouncements' }),
                    API.get({ action: 'getVehicleLogs' })
                ]);
                if (annRes.success && annRes.data) AppState.announcements = annRes.data;
                if (vehRes.success && vehRes.data) AppState.vehicleLogs = vehRes.data;
                if (forceRefresh && (annRes.success || vehRes.success)) {
                    showToast('อัปเดตข้อมูลแดชบอร์ดเรียบร้อยแล้ว', 'success');
                }
            } finally {
                if (refreshBtn && forceRefresh) {
                    refreshBtn.disabled = false;
                    refreshBtn.innerHTML = origBtnHtml;
                    if (window.lucide) lucide.createIcons();
                }
            }
        }

        // Process existing data
        const announcements = AppState.announcements || [];
        const vehicles = AppState.vehicleLogs || [];

        // Update Overview Cards
        let activeVeh = 0;
        vehicles.forEach(v => {
            if (v.Status === 'Approved') activeVeh++;
        });

        animateCounter('dashTotalAnn', announcements.length);
        animateCounter('dashTotalVeh', vehicles.length);
        animateCounter('dashActiveVeh', activeVeh);

        // Render Charts
        this.renderVehiclePieChart(vehicles);
        this.renderAnnBarChart(announcements);
        this.renderReqBarChart(vehicles);
        this.renderMonthlyTrendChart(announcements, vehicles);
    },

    renderVehiclePieChart(vehicles) {
        const ctx = document.getElementById('vehiclePieChart');
        if (!ctx) return;

        // Count by License
        const counts = {};
        vehicles.forEach(v => {
            const license = (v.CarLicense || 'ไม่ระบุ').trim().replace(/\s+/g, ' ');
            counts[license] = (counts[license] || 0) + 1;
        });

        const labels = Object.keys(counts);
        const data = Object.values(counts);

        if (this.charts.vehiclePie) this.charts.vehiclePie.destroy();

        this.charts.vehiclePie = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: labels,
                datasets: [{
                    data: data,
                    backgroundColor: [
                        this.getCSSVar('--accent-primary'),
                        this.getCSSVar('--accent-secondary'),
                        this.getCSSVar('--accent-tertiary'),
                        this.getCSSVar('--accent-info'),
                        this.getCSSVar('--accent-danger'),
                        '#8a7d6a'
                    ],
                    borderWidth: 0
                }]
            },
            options: {
                animation: false,
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'right', labels: { font: { family: this.chartFont }, color: this.getCSSVar('--text-primary') } }
                }
            }
        });
    },

    renderAnnBarChart(announcements) {
        const ctx = document.getElementById('annBarChart');
        if (!ctx) return;

        // Count by WorkGroup
        const counts = {};
        announcements.forEach(a => {
            const group = a.WorkGroup || 'ไม่ระบุ';
            counts[group] = (counts[group] || 0) + 1;
        });

        // Sort by highest count
        const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10); // Top 10
        const labels = sorted.map(item => item[0]);
        const data = sorted.map(item => item[1]);

        if (this.charts.annBar) this.charts.annBar.destroy();

        this.charts.annBar = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'จำนวนงาน',
                    data: data,
                    backgroundColor: this.getCSSVar('--accent-primary'),
                    borderRadius: 6
                }]
            },
            options: {
                animation: false,
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false }
                },
                scales: {
                    y: { 
                        beginAtZero: true, 
                        ticks: { font: { family: this.chartFont }, color: this.getCSSVar('--text-secondary') },
                        grid: { color: this.getCSSVar('--border-light') }
                    },
                    x: { 
                        ticks: { font: { family: this.chartFont }, color: this.getCSSVar('--text-secondary') },
                        grid: { color: this.getCSSVar('--border-light') }
                    }
                }
            }
        });
    },

    renderReqBarChart(vehicles) {
        const ctx = document.getElementById('reqBarChart');
        if (!ctx) return;

        // Count by Requestor
        const counts = {};
        vehicles.forEach(v => {
            let requestor = (v.Requestor || v.requestor || 'ไม่ระบุ').trim();
            counts[requestor] = (counts[requestor] || 0) + 1;
        });

        // Sort by highest count
        const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5); // Top 5 requestors
        const labels = sorted.map(item => item[0]);
        const data = sorted.map(item => item[1]);

        if (this.charts.reqBar) this.charts.reqBar.destroy();

        this.charts.reqBar = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'จำนวนการขอใช้รถ',
                    data: data,
                    backgroundColor: this.getCSSVar('--accent-secondary'),
                    borderRadius: 6
                }]
            },
            options: {
                animation: false,
                responsive: true,
                maintainAspectRatio: false,
                indexAxis: 'y',
                plugins: {
                    legend: { display: false }
                },
                scales: {
                    x: { 
                        beginAtZero: true, 
                        ticks: { stepSize: 1, font: { family: this.chartFont }, color: this.getCSSVar('--text-secondary') },
                        grid: { color: this.getCSSVar('--border-light') }
                    },
                    y: { 
                        ticks: { font: { family: this.chartFont }, color: this.getCSSVar('--text-secondary') },
                        grid: { color: this.getCSSVar('--border-light') }
                    }
                }
            }
        });
    },

    renderMonthlyTrendChart(announcements, vehicles) {
        const ctx = document.getElementById('monthlyTrendChart');
        if (!ctx) return;

        // Get last 6 months labels
        const labels = [];
        const monthsStr = [];
        const d = new Date();
        for (let i = 5; i >= 0; i--) {
            const date = new Date(d.getFullYear(), d.getMonth() - i, 1);
            labels.push(`${Calendar.THAI_MONTHS[date.getMonth()]} ${date.getFullYear() + 543}`);
            const mStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
            monthsStr.push(mStr);
        }

        // Count for each month
        const annData = new Array(6).fill(0);
        const vehData = new Array(6).fill(0);

        announcements.forEach(a => {
            if (!a.Date) return;
            const dateStr = Calendar.normalizeDate(a.Date);
            const m = dateStr.substring(0, 7);
            const idx = monthsStr.indexOf(m);
            if (idx !== -1) annData[idx]++;
        });

        vehicles.forEach(v => {
            if (!v.Date) return;
            const dateStr = Calendar.normalizeDate(v.Date);
            const m = dateStr.substring(0, 7);
            const idx = monthsStr.indexOf(m);
            if (idx !== -1) vehData[idx]++;
        });

        if (this.charts.trend) this.charts.trend.destroy();

        this.charts.trend = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [
                    {
                        label: 'การปฏิบัติงาน',
                        data: annData,
                        borderColor: this.getCSSVar('--accent-primary'),
                        backgroundColor: this.getCSSVar('--accent-primary-subtle'),
                        fill: true,
                        tension: 0.4
                    },
                    {
                        label: 'การใช้รถราชการ',
                        data: vehData,
                        borderColor: this.getCSSVar('--accent-secondary'),
                        backgroundColor: this.getCSSVar('--accent-secondary-subtle'),
                        fill: true,
                        tension: 0.4
                    }
                ]
            },
            options: {
                animation: false,
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'top', labels: { font: { family: this.chartFont }, color: this.getCSSVar('--text-primary') } }
                },
                scales: {
                    y: { 
                        beginAtZero: true, 
                        ticks: { font: { family: this.chartFont }, color: this.getCSSVar('--text-secondary') },
                        grid: { color: this.getCSSVar('--border-light') }
                    },
                    x: { 
                        ticks: { font: { family: this.chartFont }, color: this.getCSSVar('--text-secondary') },
                        grid: { color: this.getCSSVar('--border-light') }
                    }
                }
            }
        });
    }
};

// ============================================================
// 📄 EXPORT & PRINT UTILS
// ============================================================
const ExportUtils = {
    /** Export current table view to Excel */
    exportToExcel(type) {
        let tableId = '';
        let fileName = '';

        if (type === 'announcements') {
            tableId = 'announcementsTableBody';
            fileName = 'รายงานการปฏิบัติงาน_' + this.getTimestamp() + '.xlsx';
        } else if (type === 'vehicles') {
            tableId = 'vehicleTableBody';
            fileName = 'รายงานการขอใช้รถราชการ_' + this.getTimestamp() + '.xlsx';
        } else {
            return;
        }

        const table = document.getElementById(tableId).closest('table');
        if (!table) return;

        // Clone table to modify it before export
        const cloneTable = table.cloneNode(true);

        // Remove columns with 'จัดการ' or 'เอกสารแนบ' if needed, here we just remove the last column (จัดการ)
        const ths = cloneTable.querySelectorAll('th');
        if (ths.length > 0 && ths[ths.length - 1].innerText.includes('จัดการ')) {
            cloneTable.querySelectorAll('tr').forEach(row => {
                if (row.lastElementChild) {
                    row.removeChild(row.lastElementChild);
                }
            });
        }

        const wb = XLSX.utils.table_to_book(cloneTable, { sheet: "Sheet1" });
        XLSX.writeFile(wb, fileName);
    },

    /** Print simple table view */
    printTable(type) {
        document.body.classList.add('printing-table');
        if (type === 'announcements') {
            document.body.classList.add('print-announcements');
        } else if (type === 'vehicles') {
            document.body.classList.add('print-vehicles');
        }

        window.print();

        // Clean up classes after print dialog closes
        setTimeout(() => {
            document.body.classList.remove('printing-table', 'print-announcements', 'print-vehicles');
        }, 1000);
    },

    /** Generate and print the vehicle request form */
    printVehicleForm(id) {
        const item = AppState.vehicleLogs.find(v => v.ID === id);
        if (!item) {
            showToast('ไม่พบข้อมูลบันทึก', 'error');
            return;
        }

        // Populate the print template
        const template = document.getElementById('printTemplate');
        if (!template) return;

        const dateObj = new Date(Calendar.normalizeDate(item.Date));
        const thaiYear = dateObj.getFullYear() + 543;
        const thaiMonth = Calendar.THAI_MONTHS[dateObj.getMonth()];
        const thaiDay = dateObj.getDate();

        // Safe DOM updates
        const updateText = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.textContent = text || '-';
        };

        updateText('pt-date', `${thaiDay} ${thaiMonth} ${thaiYear}`);
        updateText('pt-requestor', (item.Requestor || item.requestor) + ` (จำนวน ${item.PassengerCount || 1} คน)`);
        updateText('pt-purpose', item.Purpose);
        updateText('pt-destination', item.Destination);
        updateText('pt-car', item.CarLicense);
        updateText('pt-driver', item.Driver);
        updateText('pt-time-dep', formatTime(item.DepartureTime));
        updateText('pt-time-ret', formatTime(item.ReturnTime));

        // Trigger print mode
        document.body.classList.add('printing-form');
        window.print();

        // Clean up
        setTimeout(() => {
            document.body.classList.remove('printing-form');
        }, 1000);
    },

    getTimestamp() {
        const d = new Date();
        return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    }
};

// ============================================================
// 📋 SYSTEM LOGS MODULE
// ============================================================
const SystemLogs = {
    logs: [],
    currentPage: 1,
    pageSize: 15,

    /** Fetch and render all system logs */
    async load() {
        if (!AppState.isSuperAdmin()) return;

        const container = document.getElementById('logsTableBody');
        container.innerHTML = loadingHTML();
        
        // Reset pagination
        this.currentPage = 1;

        const result = await API.get({ action: 'getLogs', username: AppState.user.username, password: AppState.user.password });

        if (result.success) {
            this.logs = result.data || [];
            this.render(1);
        } else {
            container.innerHTML = errorTableHTML(5, result.error || 'ไม่สามารถโหลดข้อมูลบันทึกระบบได้', 'SystemLogs.load()');
            this.updatePagination(0);
        }
    },

    /** Render current page of logs */
    render(page = 1) {
        this.currentPage = page;
        const container = document.getElementById('logsTableBody');
        
        if (!this.logs || this.logs.length === 0) {
            container.innerHTML = `<tr><td colspan="5">${emptyHTML('ยังไม่มีบันทึกข้อมูล')}</td></tr>`;
            this.updatePagination(0);
            return;
        }

        const start = (page - 1) * this.pageSize;
        const end = start + this.pageSize;
        const pageData = this.logs.slice(start, end);

        container.innerHTML = pageData.map((item, index) => {
            const dateObj = new Date(item.Timestamp);
            // Format to basic Thai display with time
            const dateDisplay = isNaN(dateObj.getTime()) ? escapeHtml(item.Timestamp) :
                formatThaiDate(item.Timestamp) + ' ' + dateObj.toLocaleTimeString('th-TH');

            let actionColor = 'var(--text-secondary)';
            if (item.Action === 'Add') actionColor = 'var(--accent-secondary)';
            else if (item.Action === 'Update') actionColor = 'var(--accent-tertiary)';
            else if (item.Action === 'Delete') actionColor = 'var(--accent-danger)';

            return `
              <tr class="fade-in" style="animation-delay: ${Math.min(index * 0.02, 0.5)}s">
                <td data-label="วันที่/เวลา" style="white-space: nowrap;">${dateDisplay}</td>
                <td data-label="ผู้ใช้งาน"><strong>${escapeHtml(item.Username || '-')}</strong></td>
                <td data-label="การกระทำ"><span style="color: ${actionColor}; font-weight: bold;">${escapeHtml(item.Action || '-')}</span></td>
                <td data-label="ส่วนงาน">${escapeHtml(item.Module || '-')}</td>
                <td data-label="รายละเอียด" style="max-width: 300px; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(item.Detail || '-')}</td>
              </tr>
            `;
        }).join('');

        this.updatePagination(this.logs.length);
        if (window.lucide) lucide.createIcons();
    },

    /** Update pagination UI */
    updatePagination(totalItems) {
        const totalPages = Math.ceil(totalItems / this.pageSize);
        const start = totalItems === 0 ? 0 : (this.currentPage - 1) * this.pageSize + 1;
        const end = Math.min(this.currentPage * this.pageSize, totalItems);

        // Update info text
        const infoEl = document.getElementById('logsPaginationInfo');
        if (infoEl) {
            infoEl.textContent = `กำลังแสดง ${start} ถึง ${end} จาก ${totalItems} รายการ`;
        }

        const paginationList = document.getElementById('logsPaginationList');
        if (!paginationList) return;

        let html = '';

        // Previous button
        html += `<li class="page-item ${this.currentPage === 1 ? 'disabled' : ''}">
            <a class="page-link" href="javascript:void(0)" onclick="SystemLogs.goToPage(${this.currentPage - 1})"><i data-lucide="chevron-left" style="width:14px;height:14px;"></i></a>
        </li>`;

        // Page numbers
        const range = 2;
        for (let i = 1; i <= totalPages; i++) {
            if (i === 1 || i === totalPages || (i >= this.currentPage - range && i <= this.currentPage + range)) {
                html += `<li class="page-item ${i === this.currentPage ? 'active' : ''}">
                    <a class="page-link" href="javascript:void(0)" onclick="SystemLogs.goToPage(${i})">${i}</a>
                </li>`;
            } else if (i === this.currentPage - range - 1 || i === this.currentPage + range + 1) {
                html += `<li class="page-item disabled"><span class="page-link">...</span></li>`;
            }
        }

        // Next button
        html += `<li class="page-item ${this.currentPage === totalPages || totalPages === 0 ? 'disabled' : ''}">
            <a class="page-link" href="javascript:void(0)" onclick="SystemLogs.goToPage(${this.currentPage + 1})"><i data-lucide="chevron-right" style="width:14px;height:14px;"></i></a>
        </li>`;

        paginationList.innerHTML = html;
        if (window.lucide) lucide.createIcons();
    },

    goToPage(page) {
        const totalPages = Math.ceil(this.logs.length / this.pageSize);
        if (page < 1 || page > totalPages) return;
        this.render(page);
        // Scroll to top of section
        const section = document.getElementById('page-logs');
        if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
};

// ============================================================
// 👥 USER & ADMIN MANAGEMENT MODULE (Superadmin only)
// ============================================================
const UserManager = {
    users: [],
    filteredUsers: [],
    editingUsername: null,

    /** Load users from API */
    async load() {
        if (!AppState.isSuperAdmin()) return;

        const tbody = document.getElementById('usersTableBody');
        if (tbody) tbody.innerHTML = loadingHTML();

        const summaryEl = document.getElementById('userCountSummary');
        if (summaryEl) summaryEl.textContent = 'กำลังโหลด...';

        const result = await API.get({
            action: 'getUsers',
            username: AppState.user.username,
            password: AppState.user.password
        });

        if (result.success) {
            this.users = result.data || [];
            this.filteredUsers = [...this.users];
            this.filter();
        } else {
            if (tbody) tbody.innerHTML = errorTableHTML(5, result.error || 'ไม่สามารถโหลดข้อมูลผู้ใช้งานได้', 'UserManager.load()');
            if (summaryEl) summaryEl.textContent = 'เกิดข้อผิดพลาด';
            showToast(result.error || 'โหลดข้อมูลผู้ใช้ไม่สำเร็จ', 'error');
        }
    },

    /** Filter users by search text and role select */
    filter() {
        const searchInput = document.getElementById('userSearchInput');
        const roleFilter = document.getElementById('userRoleFilter');
        const query = searchInput ? searchInput.value.trim().toLowerCase() : '';
        const role = roleFilter ? roleFilter.value : '';

        this.filteredUsers = this.users.filter(u => {
            const matchQuery = !query ||
                (u.username && u.username.toLowerCase().includes(query)) ||
                (u.name && u.name.toLowerCase().includes(query));
            const matchRole = !role || (u.role && u.role.toLowerCase() === role.toLowerCase());
            return matchQuery && matchRole;
        });

        this.render();
    },

    /** Render users table */
    render() {
        const tbody = document.getElementById('usersTableBody');
        const summaryEl = document.getElementById('userCountSummary');
        if (!tbody) return;

        if (summaryEl) {
            summaryEl.textContent = `พบ ${this.filteredUsers.length} จากทั้งหมด ${this.users.length} คน`;
        }

        if (this.filteredUsers.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5">${emptyHTML('ไม่พบข้อมูลผู้ใช้งาน')}</td></tr>`;
            if (window.lucide) lucide.createIcons();
            return;
        }

        tbody.innerHTML = this.filteredUsers.map((item, index) => {
            const roleLower = (item.role || 'user').toLowerCase();
            let roleBadge = '';
            if (roleLower === 'superadmin') {
                roleBadge = '<span class="badge-role badge-role-superadmin"><i data-lucide="crown" style="width:13px;height:13px;"></i> Superadmin</span>';
            } else if (roleLower === 'admin') {
                roleBadge = '<span class="badge-role badge-role-admin"><i data-lucide="shield" style="width:13px;height:13px;"></i> Admin</span>';
            } else {
                roleBadge = '<span class="badge-role badge-role-user"><i data-lucide="user" style="width:13px;height:13px;"></i> User</span>';
            }

            const isCurrentLoggedIn = AppState.user &&
                AppState.user.username &&
                item.username &&
                AppState.user.username.toLowerCase() === item.username.toLowerCase();

            const youBadge = isCurrentLoggedIn ? '<span class="badge bg-light text-dark border ms-1" style="font-size:10px;">(คุณ)</span>' : '';

            return `
              <tr class="fade-in">
                <td class="text-center text-muted" data-label="#">${index + 1}</td>
                <td data-label="Username">
                  <div class="fw-semibold text-primary font-monospace">${escapeHtml(item.username)} ${youBadge}</div>
                </td>
                <td data-label="ชื่อ-นามสกุล">
                  <div class="fw-medium">${escapeHtml(item.name || '-')}</div>
                </td>
                <td data-label="สิทธิ์ (Role)">
                  ${roleBadge}
                </td>
                <td class="text-center" data-label="จัดการ">
                  <div class="d-flex justify-content-center gap-1">
                    <button class="btn btn-sm btn-outline-primary" title="แก้ไขข้อมูล" onclick="UserManager.showEditModal('${escapeHtml(item.username)}')">
                      <i data-lucide="edit-3" style="width:14px;height:14px;"></i>
                    </button>
                    ${isCurrentLoggedIn ? `
                      <button class="btn btn-sm btn-outline-secondary" disabled title="ไม่สามารถลบบัญชีของตัวเองได้">
                        <i data-lucide="trash-2" style="width:14px;height:14px;"></i>
                      </button>
                    ` : `
                      <button class="btn btn-sm btn-outline-danger" title="ลบผู้ใช้" onclick="UserManager.deleteUser('${escapeHtml(item.username)}')">
                        <i data-lucide="trash-2" style="width:14px;height:14px;"></i>
                      </button>
                    `}
                  </div>
                </td>
              </tr>
            `;
        }).join('');

        if (window.lucide) lucide.createIcons();
    },

    /** Show Add Modal */
    showAddModal() {
        this.editingUsername = null;
        document.getElementById('userFormMode').value = 'add';
        document.getElementById('userModalTitle').innerHTML = '<i data-lucide="user-plus" style="width:18px;height:18px;" class="me-2 text-primary"></i>เพิ่มผู้ดูแลระบบ (Admin) / ผู้ใช้';
        
        const usernameInput = document.getElementById('userModalUsername');
        usernameInput.value = '';
        usernameInput.disabled = false;
        document.getElementById('userModalUsernameHelp').textContent = 'ใช้สำหรับเข้าสู่ระบบ ภาษาอังกฤษหรือตัวเลข (ห้ามซ้ำ)';

        document.getElementById('userModalName').value = '';

        const passwordInput = document.getElementById('userModalPassword');
        passwordInput.value = '';
        passwordInput.required = true;
        document.getElementById('userModalPasswordReq').style.display = 'inline';
        document.getElementById('userModalPasswordHelp').textContent = 'กำหนดรหัสผ่านสำหรับเข้าสู่ระบบ (จำเป็น)';

        document.getElementById('userModalRole').value = 'Admin';

        bootstrap.Modal.getOrCreateInstance(document.getElementById('userModal')).show();
        if (window.lucide) lucide.createIcons();
    },

    /** Show Edit Modal */
    showEditModal(username) {
        const user = this.users.find(u => u.username.toLowerCase() === username.toLowerCase());
        if (!user) {
            showToast('ไม่พบข้อมูลผู้ใช้', 'error');
            return;
        }

        this.editingUsername = user.username;
        document.getElementById('userFormMode').value = 'edit';
        document.getElementById('userModalTitle').innerHTML = `<i data-lucide="edit-3" style="width:18px;height:18px;" class="me-2 text-primary"></i>แก้ไขข้อมูลผู้ใช้: <strong>${escapeHtml(user.username)}</strong>`;

        const usernameInput = document.getElementById('userModalUsername');
        usernameInput.value = user.username;
        usernameInput.disabled = true;
        document.getElementById('userModalUsernameHelp').textContent = 'Username ไม่สามารถเปลี่ยนแปลงได้';

        document.getElementById('userModalName').value = user.name || '';

        const passwordInput = document.getElementById('userModalPassword');
        passwordInput.value = '';
        passwordInput.required = false;
        document.getElementById('userModalPasswordReq').style.display = 'none';
        document.getElementById('userModalPasswordHelp').textContent = 'เว้นว่างไว้หากไม่ต้องการเปลี่ยนรหัสผ่าน';

        document.getElementById('userModalRole').value = user.role || 'Admin';

        bootstrap.Modal.getOrCreateInstance(document.getElementById('userModal')).show();
        if (window.lucide) lucide.createIcons();
    },

    /** Toggle password field visibility */
    togglePasswordVisibility() {
        const passwordInput = document.getElementById('userModalPassword');
        const icon = document.getElementById('userModalPasswordToggleIcon');
        if (!passwordInput || !icon) return;

        if (passwordInput.type === 'password') {
            passwordInput.type = 'text';
            icon.setAttribute('data-lucide', 'eye-off');
        } else {
            passwordInput.type = 'password';
            icon.setAttribute('data-lucide', 'eye');
        }
        if (window.lucide) lucide.createIcons();
    },

    /** Save user (Add or Edit) */
    async save() {
        if (!AppState.isSuperAdmin()) return;

        const mode = document.getElementById('userFormMode').value;
        const username = document.getElementById('userModalUsername').value.trim();
        const name = document.getElementById('userModalName').value.trim();
        const password = document.getElementById('userModalPassword').value.trim();
        const role = document.getElementById('userModalRole').value;

        if (mode === 'add') {
            if (!username) {
                showToast('กรุณากรอก Username', 'error');
                return;
            }
            if (!name) {
                showToast('กรุณากรอก ชื่อ-นามสกุล', 'error');
                return;
            }
            if (!password) {
                showToast('กรุณากรอก รหัสผ่าน', 'error');
                return;
            }
        } else {
            if (!name) {
                showToast('กรุณากรอก ชื่อ-นามสกุล', 'error');
                return;
            }
        }

        const saveBtn = document.getElementById('btnSaveUser');
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>กำลังบันทึก...';

        let result;
        if (mode === 'add') {
            result = await API.post({
                action: 'addUser',
                targetUsername: username,
                targetPassword: password,
                targetName: name,
                targetRole: role
            });
        } else {
            result = await API.post({
                action: 'updateUser',
                targetUsername: this.editingUsername,
                targetPassword: password || undefined,
                targetName: name,
                targetRole: role
            });
        }

        saveBtn.disabled = false;
        saveBtn.innerHTML = '<i data-lucide="save" style="width:16px;height:16px;" class="me-2"></i>บันทึกข้อมูล';

        if (result.success) {
            showToast(result.message || (mode === 'add' ? 'เพิ่มผู้ใช้งานสำเร็จ' : 'แก้ไขข้อมูลสำเร็จ'), 'success');
            const modalEl = document.getElementById('userModal');
            const modalInstance = bootstrap.Modal.getInstance(modalEl);
            if (modalInstance) modalInstance.hide();

            // If updating current logged in user name or role, update AppState
            if (mode === 'edit' && AppState.user && AppState.user.username.toLowerCase() === this.editingUsername.toLowerCase()) {
                AppState.user.name = name;
                AppState.user.role = role;
                AppState.saveUser(AppState.user);
                showApp();
            }

            await this.load();
        } else {
            showToast(result.error || 'เกิดข้อผิดพลาดในการบันทึกข้อมูล', 'error');
        }
    },

    /** Delete a user */
    async deleteUser(username) {
        if (!AppState.isSuperAdmin()) return;

        if (AppState.user && AppState.user.username.toLowerCase() === username.toLowerCase()) {
            showToast('ไม่สามารถลบบัญชีของตัวเองได้', 'error');
            return;
        }

        if (!confirm(`ยืนยันการลบผู้ใช้ "${username}" หรือไม่?\nการดำเนินการนี้ไม่สามารถยกเลิกได้`)) {
            return;
        }

        showToast('กำลังลบผู้ใช้...', 'info');
        const result = await API.post({
            action: 'deleteUser',
            targetUsername: username
        });

        if (result.success) {
            showToast(result.message || 'ลบผู้ใช้เรียบร้อยแล้ว', 'success');
            await this.load();
        } else {
            showToast(result.error || 'ลบผู้ใช้ไม่สำเร็จ', 'error');
        }
    }
};

// ============================================================
// 📲 PWA MANAGER (Service Worker & Install Experience)
// ============================================================
const PWAManager = {
    deferredPrompt: null,
    DISMISS_COOLDOWN_MS: 7 * 24 * 60 * 60 * 1000, // 7 days

    isStandalone() {
        return (
            (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
            window.navigator.standalone === true
        );
    },

    isIos() {
        const ua = window.navigator.userAgent || '';
        return (
            /iphone|ipad|ipod/i.test(ua) ||
            (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
        );
    },

    isMobileViewport() {
        return window.matchMedia && window.matchMedia('(max-width: 860px)').matches;
    },

    init() {
        // 1. Register Service Worker on HTTP/HTTPS origins
        if (
            'serviceWorker' in navigator &&
            (location.protocol === 'https:' || location.protocol === 'http:')
        ) {
            window.addEventListener('load', () => {
                navigator.serviceWorker.register('./sw.js').catch((err) => {
                    console.warn('[PWA] Service Worker registration skipped:', err.message);
                });
            });
        }

        if (this.isStandalone()) {
            this.hideAllInstallPrompts();
            return;
        }

        // 2. Capture Chrome/Android install prompt
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            this.deferredPrompt = e;
            this.updateInstallUI();
        });

        // 3. Support iOS Safari Add-to-Home-Screen guide
        if (this.isIos()) {
            this.updateInstallUI();
        }

        // 4. Handle successful installation
        window.addEventListener('appinstalled', () => {
            this.deferredPrompt = null;
            this.hideAllInstallPrompts();
            showToast('ติดตั้งแอป CPD-RAYONG ลงหน้าจอมือถือเรียบร้อยแล้ว', 'success');
        });

        // Re-check banner visibility on viewport resize
        window.addEventListener('resize', () => this.updateInstallUI());
    },

    isRecentlyDismissed() {
        try {
            const ts = Number(localStorage.getItem('omsPwaDismissedAt') || 0);
            return ts > 0 && Date.now() - ts < this.DISMISS_COOLDOWN_MS;
        } catch (e) {
            return false;
        }
    },

    updateInstallUI() {
        const banner = document.getElementById('pwaInstallBanner');
        const sheetBtn = document.getElementById('mobileSheetInstallBtn');

        if (this.isStandalone()) {
            this.hideAllInstallPrompts();
            return;
        }

        const canInstall = Boolean(this.deferredPrompt) || this.isIos();
        if (sheetBtn) {
            sheetBtn.style.display = canInstall ? 'flex' : 'none';
        }

        if (banner) {
            if (canInstall && this.isMobileViewport() && !this.isRecentlyDismissed()) {
                banner.style.display = 'flex';
                if (window.lucide) lucide.createIcons();
            } else {
                banner.style.display = 'none';
            }
        }
    },

    hideAllInstallPrompts() {
        const banner = document.getElementById('pwaInstallBanner');
        const sheetBtn = document.getElementById('mobileSheetInstallBtn');
        if (banner) banner.style.display = 'none';
        if (sheetBtn) sheetBtn.style.display = 'none';
    },

    async triggerInstall() {
        if (this.deferredPrompt) {
            this.deferredPrompt.prompt();
            const choice = await this.deferredPrompt.userChoice;
            if (choice && choice.outcome === 'accepted') {
                this.deferredPrompt = null;
                this.hideAllInstallPrompts();
            }
            return;
        }

        if (this.isIos()) {
            const modalEl = document.getElementById('iosInstallModal');
            if (modalEl) {
                bootstrap.Modal.getOrCreateInstance(modalEl).show();
                if (window.lucide) lucide.createIcons();
            }
            return;
        }

        showToast('แตะเมนูเบราว์เซอร์ แล้วเลือก "ติดตั้งแอป" หรือ "เพิ่มไปยังหน้าจอหลัก"', 'info');
    },

    dismissBanner() {
        try {
            localStorage.setItem('omsPwaDismissedAt', String(Date.now()));
        } catch (e) {}
        const banner = document.getElementById('pwaInstallBanner');
        if (banner) banner.style.display = 'none';
    }
};

// ============================================================
// 📱 MOBILE NATIVE UX GESTURES (Swipe, Sheet Drag & Pull-to-Refresh)
// ============================================================
const MobileNativeUX = {
    isRefreshing: false,

    init() {
        this.initTopbarAvatarSheetTrigger();
        this.initCalendarSwipe();
        this.initMobileSheetSwipeToClose();
        this.initModalBottomSheetSwipe();
        this.initPullToRefresh();
    },

    /** Tapping top-right profile avatar on mobile opens the Account & Menu Bottom Sheet */
    initTopbarAvatarSheetTrigger() {
        const userPill = document.querySelector('.topbar-user');
        if (!userPill) return;
        userPill.addEventListener('click', () => {
            if (window.matchMedia('(max-width: 860px)').matches) {
                toggleMobileNav();
            }
        });
    },

    /** Swipe Left / Right on Calendar Grid to switch months like a Native Calendar App */
    initCalendarSwipe() {
        const grid = document.getElementById('calendarGrid');
        if (!grid) return;

        let startX = 0;
        let startY = 0;

        grid.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
        }, { passive: true });

        grid.addEventListener('touchend', (e) => {
            if (!startX || e.changedTouches.length !== 1) return;
            const scrollWrap = grid.closest('.calendar-container-scroll');
            // Skip month swipe if user has set custom wide min-width causing horizontal scroll
            if (scrollWrap && scrollWrap.scrollWidth > scrollWrap.clientWidth + 6) {
                startX = 0;
                return;
            }

            const dx = e.changedTouches[0].clientX - startX;
            const dy = e.changedTouches[0].clientY - startY;
            startX = 0;

            if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.6) {
                if (dx < 0) {
                    Calendar.next();
                } else {
                    Calendar.prev();
                }
            }
        }, { passive: true });
    },

    /** Drag down on #mobileNav bottom sheet to dismiss naturally */
    initMobileSheetSwipeToClose() {
        const sheet = document.getElementById('mobileNav');
        if (!sheet) return;

        let startY = null;
        let currentDy = 0;

        sheet.addEventListener('touchstart', (e) => {
            if (!sheet.classList.contains('show') || e.touches.length !== 1) return;
            if (sheet.scrollTop > 2) return;
            startY = e.touches[0].clientY;
            currentDy = 0;
        }, { passive: true });

        sheet.addEventListener('touchmove', (e) => {
            if (startY === null) return;
            const dy = e.touches[0].clientY - startY;
            if (dy > 0 && sheet.scrollTop <= 0) {
                currentDy = dy;
                sheet.style.transition = 'none';
                sheet.style.transform = `translateY(${dy}px)`;
            }
        }, { passive: true });

        sheet.addEventListener('touchend', () => {
            if (startY === null) return;
            sheet.style.transition = '';
            if (currentDy > 72) {
                closeMobileNav();
            } else {
                sheet.style.transform = '';
            }
            startY = null;
            currentDy = 0;
        }, { passive: true });
    },

    /** Drag down on any Bootstrap Modal header on mobile (<= 768px) to dismiss Bottom Sheet */
    initModalBottomSheetSwipe() {
        let activeDialog = null;
        let activeModal = null;
        let startY = null;
        let currentDy = 0;

        document.addEventListener('touchstart', (e) => {
            if (!window.matchMedia('(max-width: 768px)').matches || e.touches.length !== 1) return;
            const header = e.target.closest('.modal.show .modal-header');
            if (!header) return;
            activeModal = header.closest('.modal');
            activeDialog = activeModal ? activeModal.querySelector('.modal-dialog') : null;
            if (!activeDialog) return;

            startY = e.touches[0].clientY;
            currentDy = 0;
        }, { passive: true });

        document.addEventListener('touchmove', (e) => {
            if (!activeDialog || startY === null) return;
            const dy = e.touches[0].clientY - startY;
            if (dy > 0) {
                currentDy = dy;
                activeDialog.style.transition = 'none';
                activeDialog.style.transform = `translateY(${dy}px)`;
            }
        }, { passive: true });

        document.addEventListener('touchend', () => {
            if (!activeDialog || startY === null) return;
            const dialogRef = activeDialog;
            const modalRef = activeModal;
            dialogRef.style.transition = '';

            if (currentDy > 78 && modalRef) {
                const instance = bootstrap.Modal.getInstance(modalRef);
                if (instance) {
                    modalRef.addEventListener('hidden.bs.modal', () => {
                        dialogRef.style.transform = '';
                    }, { once: true });
                    instance.hide();
                } else {
                    dialogRef.style.transform = '';
                }
            } else {
                dialogRef.style.transform = '';
            }

            activeDialog = null;
            activeModal = null;
            startY = null;
            currentDy = 0;
        }, { passive: true });
    },

    /** Pull-to-Refresh gesture when scrolled to the top on mobile */
    initPullToRefresh() {
        const indicator = document.getElementById('pullToRefreshIndicator');
        const icon = document.getElementById('ptrIcon');
        const spinner = document.getElementById('ptrSpinner');
        const text = document.getElementById('ptrText');
        if (!indicator) return;

        let startY = null;
        let startX = null;
        let pullDistance = 0;

        document.addEventListener('touchstart', (e) => {
            if (
                this.isRefreshing ||
                !window.matchMedia('(max-width: 860px)').matches ||
                window.scrollY > 2 ||
                e.touches.length !== 1 ||
                document.querySelector('.modal.show') ||
                document.getElementById('mobileNav')?.classList.contains('show') ||
                e.target.closest('.table-responsive, .modal, .mobile-nav, .mobile-bottom-nav')
            ) {
                startY = null;
                return;
            }
            startY = e.touches[0].clientY;
            startX = e.touches[0].clientX;
            pullDistance = 0;
        }, { passive: true });

        document.addEventListener('touchmove', (e) => {
            if (startY === null || this.isRefreshing) return;
            if (window.scrollY > 2) {
                startY = null;
                return;
            }
            const dy = e.touches[0].clientY - startY;
            const dx = e.touches[0].clientX - startX;

            // Ignore horizontal swipes (e.g., calendar month swipe)
            if (Math.abs(dx) > Math.abs(dy)) return;

            if (dy > 18) {
                pullDistance = Math.min(86, (dy - 18) * 0.45);
                indicator.classList.add('visible');
                indicator.style.transform = `translateY(${Math.round(pullDistance - 24)}px)`;

                const isReady = pullDistance >= 54;
                indicator.classList.toggle('ready', isReady);
                if (text) text.textContent = isReady ? 'ปล่อยเพื่ออัปเดตข้อมูล' : 'ดึงลงเพื่อรีเฟรช';
            } else {
                pullDistance = 0;
                indicator.classList.remove('visible', 'ready');
                indicator.style.transform = '';
            }
        }, { passive: true });

        document.addEventListener('touchend', async () => {
            if (startY === null || this.isRefreshing) return;
            const triggered = pullDistance >= 54;
            startY = null;
            pullDistance = 0;

            if (!triggered) {
                indicator.classList.remove('visible', 'ready');
                indicator.style.transform = '';
                return;
            }

            this.isRefreshing = true;
            indicator.classList.remove('ready');
            indicator.classList.add('visible');
            indicator.style.transform = 'translateY(8px)';
            if (icon) icon.style.display = 'none';
            if (spinner) spinner.style.display = 'inline-block';
            if (text) text.textContent = 'กำลังอัปเดต...';

            try {
                await refreshCurrentView();
            } finally {
                setTimeout(() => {
                    indicator.classList.remove('visible', 'ready');
                    indicator.style.transform = '';
                    if (icon) icon.style.display = '';
                    if (spinner) spinner.style.display = 'none';
                    if (text) text.textContent = 'ดึงลงเพื่อรีเฟรช';
                    this.isRefreshing = false;
                }, 350);
            }
        }, { passive: true });
    }
};
