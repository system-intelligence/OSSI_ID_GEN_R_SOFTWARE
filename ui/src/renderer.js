// Tauri bridge: keeps the Electron-style ipcRenderer.invoke(channel, ...args) calls below unchanged
// and forwards them to the Rust commands in src-tauri/src/main.rs.
const ipcRenderer = {
    invoke(channel, ...args) {
        const { invoke } = window.__TAURI__.core;
        switch (channel) {
            case 'check-pin-setup': return invoke('check_pin_setup');
            case 'setup-pin': return invoke('setup_pin', { pin: args[0] });
            case 'verify-pin': return invoke('verify_pin', { pin: args[0] });
            case 'get-all-records': return invoke('get_all_records');
            case 'reset-database': return invoke('reset_database');
            case 'generate-svg': return invoke('generate_svg', { data: args[0] });
            case 'get-card-preview': return invoke('get_card_preview', { controlNumber: args[0] });
            case 'open-card-folder': return invoke('open_card_folder', { controlNumber: args[0] });
            case 'save-paper-copy': return invoke('save_paper_copy', { controlNumber: args[0], frontJpeg: args[1], backJpeg: args[2] });
            case 'get-printer-status': return invoke('get_printer_status');
            case 'log-print': return invoke('log_print', { controlNumber: args[0], side: args[1], reason: args[2] ?? null, printer: args[3] ?? null });
            case 'get-print-history': return invoke('get_print_history', { controlNumber: args[0] });
            case 'get-print-summary': return invoke('get_print_summary');
            case 'get-print-log': return invoke('get_print_log');
            case 'get-export-candidates': return invoke('get_export_candidates');
            case 'export-for-printing': return invoke('export_for_printing', { password: args[0], controlNumbers: args[1] });
            case 'import-print-transfer': return invoke('import_print_transfer', { dataBase64: args[0], password: args[1], fileName: args[2] });
            case 'get-transfer-history': return invoke('get_transfer_history');
            case 'open-exports-folder': return invoke('open_exports_folder');
            case 'get-card-for-edit': return invoke('get_card_for_edit', { controlNumber: args[0] });
            case 'update-card': return invoke('update_card', { controlNumber: args[0], changes: args[1] });
            case 'find-card': return invoke('find_card', { controlNumber: args[0] });
            case 'read-website-card': return invoke('read_website_card', { dataBase64: args[0], password: args[1] });
            default: return Promise.reject(new Error(`Unknown channel: ${channel}`));
        }
    }
};
const { formatMobileInput, formatLandlineInput, isValidMobileInput, isValidLandlineInput } = window.OssiPhone;

const idPicInput = document.getElementById('idPicInput');
const sigInput = document.getElementById('sigInput');
const preview = document.getElementById('preview');
const sigPreview = document.getElementById('sigPreview');
const downloadBtn = document.getElementById('downloadBtn');
const updateBtn = document.getElementById('updateBtn');
const status = document.getElementById('status');

const lastNameInput = document.getElementById('lastName');
const firstNameInput = document.getElementById('firstName');
const positionInput = document.getElementById('position');
const positionOtherInput = document.getElementById('position-other');

const middleInitialInput = document.getElementById('middleInitial');
const suffixInput = document.getElementById('suffix');

const idDropArea = document.getElementById('idDropArea');
const sigDropArea = document.getElementById('sigDropArea');

const idPlaceholder = document.querySelector('#idDropArea').parentElement.querySelector('.placeholder-text');
const sigPlaceholder = document.querySelector('#sigDropArea').parentElement.querySelector('.placeholder-text');

const backFirstNameInput = document.getElementById('back-firstName');
const backMiddleInitialInput = document.getElementById('back-middleInitial');
const backSurnameInput = document.getElementById('back-surname');
const backSuffixInput = document.getElementById('back-suffix');
const backAddress1Input = document.getElementById('back-address1');
const backAddress2Input = document.getElementById('back-address2');
const backRelationshipInput = document.getElementById('back-relationship');
// "Please specify" box under Relationship, shown only when Others is chosen (v1.6.2)
const backRelationshipOtherInput = document.getElementById('back-relationship-other');

// Lost card contact (v1.6.3): the back's "if found, please contact" number, by Field staff / Office staff.
// The numbers are also in src-tauri/src/main.rs (what the card prints): change both together.
const STAFF_CONTACT = { field: '+63 927-430-1483', office: '+63 917-567-9888' };
let staffGroup = 'field';

// What a position suggests: the guard ranks are field staff, anything else office staff (changeable by hand)
function groupForPosition(position) {
    return ['SECURITY GUARD', 'SECURITY OFFICER', ''].includes(String(position || '').trim().toUpperCase()) ? 'field' : 'office';
}

// Marks one switch's buttons and writes its hint
function showStaffGroup(buttons, hint, group) {
    buttons.forEach(btn => {
        const active = btn.dataset.staffGroup === group;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', String(active));
    });
    hint.textContent = `Back of the card: if found, please contact ${STAFF_CONTACT[group]}`;
}

function setStaffGroup(group) {
    staffGroup = group === 'office' ? 'office' : 'field';
    showStaffGroup(document.querySelectorAll('#front-panel [data-staff-group]'), document.getElementById('staff-group-hint'), staffGroup);
}

document.querySelectorAll('#front-panel [data-staff-group]').forEach(btn =>
    btn.addEventListener('click', () => setStaffGroup(btn.dataset.staffGroup)));
setStaffGroup('field');
const backContactInput = document.getElementById('back-contact');
// Employee's ID number, pasted from the employee ID system (stored as control_number, as before)
const idNumberInput = document.getElementById('idNumber');
const idNumberHint = document.getElementById('idNumberHint');

let idPicBase64 = null;
let sigBase64 = null;
let dataUpdated = false;
let activeTab = 'front';
// ID number of the front downloaded in this session; the back ID is filed under it
let issuedControlNumber = '';
// SVG (data URL) of the card last downloaded from each tab, cleared as soon as that tab is edited again
const lastGenerated = { front: null, back: null };
let recordsSearchText = '';
let recordsSortColumn = 'createdAt';
let recordsSortDirection = 'desc';


// Custom Select Functionality
document.addEventListener('DOMContentLoaded', function() {
    // PIN Lock Screen Logic
    const lockScreen = document.getElementById('lockScreen');
    const lockSubtitle = document.getElementById('lockSubtitle');
    const pinInputsContainer = document.getElementById('pinInputs');
    const unlockBtn = document.getElementById('unlockBtn');
    const unlockBtnText = document.getElementById('unlockBtnText');
    const lockError = document.getElementById('lockError');
    const pinBoxes = pinInputsContainer.querySelectorAll('.pin-box');
    const container = document.querySelector('.container');

    let isUnlocked = false;
    let isSetupMode = false;

    function hideMainApp() {
        if (container) container.style.display = 'none';
    }

    function showMainApp() {
        if (container) container.style.display = '';
    }

    function showError() {
        pinBoxes.forEach(box => box.classList.add('error'));
        lockError.textContent = 'Incorrect PIN. Please try again.';
        setTimeout(() => {
            pinBoxes.forEach(box => box.classList.remove('error'));
            pinBoxes.forEach(box => box.value = '');
            pinBoxes[0].focus();
        }, 600);
    }

    async function checkPinSetup() {
        const result = await ipcRenderer.invoke('check-pin-setup');
        isSetupMode = !result.setupComplete;
        if (isSetupMode) {
            lockSubtitle.textContent = 'Create a 4-digit PIN to secure the app';
            unlockBtnText.textContent = 'Set PIN';
        } else {
            lockSubtitle.textContent = 'Enter PIN to continue';
            unlockBtnText.textContent = 'Unlock';
        }
        pinBoxes[0].focus();
    }

    async function handleUnlock() {
        const pin = Array.from(pinBoxes).map(box => box.value).join('');
        if (pin.length !== 4) {
            lockError.textContent = 'Please enter a 4-digit PIN';
            return;
        }

        if (isSetupMode) {
            const result = await ipcRenderer.invoke('setup-pin', pin);
            if (result.success) {
                isUnlocked = true;
                lockScreen.style.display = 'none';
                showMainApp();
            } else {
                lockError.textContent = 'Failed to setup PIN. Please try again.';
                pinBoxes.forEach(box => { box.value = ''; box.classList.remove('error'); });
                pinBoxes[0].focus();
            }
            return;
        }

        const result = await ipcRenderer.invoke('verify-pin', pin);
        if (result.success) {
            isUnlocked = true;
            lockScreen.style.display = 'none';
            showMainApp();
        } else {
            showError();
        }
    }

    pinBoxes.forEach((box, index) => {
        box.addEventListener('input', function(e) {
            box.value = box.value.replace(/\D/g, ''); // PIN is digits only
            if (box.value.length === 1 && index < pinBoxes.length - 1) {
                pinBoxes[index + 1].focus();
            }
            lockError.textContent = '';
        });

        box.addEventListener('keydown', function(e) {
            if (e.key === 'Backspace' && box.value === '' && index > 0) {
                pinBoxes[index - 1].focus();
            }
            if (e.key === 'Enter') {
                handleUnlock();
            }
        });

        box.addEventListener('paste', function(e) {
            e.preventDefault();
            const paste = (e.clipboardData || window.clipboardData).getData('text').slice(0, 4);
            const digits = paste.replace(/\D/g, '').split('');
            digits.forEach((digit, i) => {
                if (pinBoxes[i]) pinBoxes[i].value = digit;
            });
            if (digits.length > 0 && digits.length < 4) {
                pinBoxes[digits.length].focus();
            } else if (digits.length === 4) {
                handleUnlock();
            }
        });
    });

    unlockBtn.addEventListener('click', handleUnlock);

    hideMainApp();
    checkPinSetup();

    // Front suffix custom select
    const suffixWrapper = document.getElementById('suffix-wrapper');
    const suffixTrigger = document.getElementById('suffix-trigger');
    const suffixSelect = document.getElementById('suffix');
    const suffixOptions = suffixWrapper.querySelectorAll('.option');
    const suffixChevron = suffixWrapper.querySelector('.chevron');
    
    suffixTrigger.addEventListener('click', function(e) {
        e.stopPropagation();
        suffixWrapper.classList.toggle('open');
        suffixChevron.classList.toggle('rotate');
    });
    
    suffixOptions.forEach(option => {
        option.addEventListener('click', function() {
            const value = this.dataset.value;
            suffixSelect.value = value;
            suffixTrigger.querySelector('.select-text').textContent = this.textContent;
            suffixWrapper.classList.remove('open');
            suffixChevron.classList.remove('rotate');
            
            // Trigger change event
            const event = new Event('change', { bubbles: true });
            suffixSelect.dispatchEvent(event);
        });
    });
    
    // Back suffix custom select
    const backSuffixWrapper = document.getElementById('back-suffix-wrapper');
    const backSuffixTrigger = document.getElementById('back-suffix-trigger');
    const backSuffixSelect = document.getElementById('back-suffix');
    const backSuffixOptions = backSuffixWrapper.querySelectorAll('.option');
    const backSuffixChevron = backSuffixWrapper.querySelector('.chevron');
    
    backSuffixTrigger.addEventListener('click', function(e) {
        e.stopPropagation();
        backSuffixWrapper.classList.toggle('open');
        backSuffixChevron.classList.toggle('rotate');
    });
    
    backSuffixOptions.forEach(option => {
        option.addEventListener('click', function() {
            const value = this.dataset.value;
            backSuffixSelect.value = value;
            backSuffixTrigger.querySelector('.select-text').textContent = this.textContent;
            backSuffixWrapper.classList.remove('open');
            backSuffixChevron.classList.remove('rotate');
            
            // Trigger change event
            const event = new Event('change', { bubbles: true });
            backSuffixSelect.dispatchEvent(event);
        });
    });
    
    // Relationship custom select
    const backRelationshipWrapper = document.getElementById('back-relationship-wrapper');
    const backRelationshipTrigger = document.getElementById('back-relationship-trigger');
    const backRelationshipOptions = backRelationshipWrapper.querySelectorAll('.option');
    const backRelationshipChevron = backRelationshipWrapper.querySelector('.chevron');

    backRelationshipTrigger.addEventListener('click', function(e) {
        e.stopPropagation();
        backRelationshipWrapper.classList.toggle('open');
        backRelationshipChevron.classList.toggle('rotate');
    });

    backRelationshipOptions.forEach(option => {
        option.addEventListener('click', function() {
            backRelationshipInput.value = this.dataset.value;
            backRelationshipTrigger.querySelector('.select-text').textContent = this.textContent;
            backRelationshipWrapper.classList.remove('open');
            backRelationshipChevron.classList.remove('rotate');
            showRelationshipOther(this.dataset.value === 'OTHERS', '');
            if (this.dataset.value === 'OTHERS') backRelationshipOtherInput.focus();

            const event = new Event('change', { bubbles: true });
            backRelationshipInput.dispatchEvent(event);
        });
    });

    // Position dropdown
    const positionWrapper = document.getElementById('position-wrapper');
    const positionTrigger = document.getElementById('position-trigger');
    const positionSelect = document.getElementById('position');
    const positionOptions = positionWrapper.querySelectorAll('.option');
    const positionChevron = positionWrapper.querySelector('.chevron');
    
    positionTrigger.addEventListener('click', function(e) {
        e.stopPropagation();
        positionWrapper.classList.toggle('open');
        positionChevron.classList.toggle('rotate');
    });
    
    positionOptions.forEach(option => {
        option.addEventListener('click', function() {
            const value = this.dataset.value;
            positionSelect.value = value;
            positionTrigger.querySelector('.select-text').textContent = this.textContent;
            positionWrapper.classList.remove('open');
            positionChevron.classList.remove('rotate');
            
            if (value === 'OTHERS') {
                positionOtherInput.style.display = 'block';
                positionOtherInput.focus();
            } else {
                positionOtherInput.style.display = 'none';
                positionOtherInput.value = '';
            }
            // The lost card contact follows the position; Others starts on Office staff and can be switched
            setStaffGroup(groupForPosition(value));
            
            const event = new Event('change', { bubbles: true });
            positionSelect.dispatchEvent(event);
        });
    });
    
    // Grey out placeholder values and highlight the chosen option in every custom select
    function syncSelectStates() {
        document.querySelectorAll('.select-wrapper').forEach(wrapper => {
            const select = wrapper.querySelector('select');
            wrapper.querySelector('.select-trigger').classList.toggle('is-placeholder', select.value === '');
            wrapper.querySelectorAll('.option').forEach(option => {
                option.classList.toggle('selected', option.dataset.value === select.value);
            });
        });
    }
    syncSelectStates();
    document.addEventListener('click', syncSelectStates);

    // Open custom selects from the keyboard
    document.addEventListener('keydown', function(e) {
        if (!e.target.classList.contains('select-trigger')) return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.target.click();
        } else if (e.key === 'Escape') {
            document.body.click();
        }
    });

    // Searchable dropdowns (Province of Birth): type to filter, arrow keys to move, Enter to pick, Esc to close
    document.querySelectorAll('.select-options.searchable').forEach(panel => {
        const wrapper = panel.closest('.select-wrapper');
        const trigger = wrapper.querySelector('.select-trigger');
        const chevron = wrapper.querySelector('.chevron');
        const input = panel.querySelector('.select-search-input');
        const noResults = panel.querySelector('.select-no-results');

        const visibleOptions = () => Array.from(panel.querySelectorAll('.option')).filter(o => !o.hidden);

        function highlight(option) {
            panel.querySelectorAll('.option.highlighted').forEach(o => o.classList.remove('highlighted'));
            if (option) {
                option.classList.add('highlighted');
                option.scrollIntoView({ block: 'nearest' });
            }
        }

        // While searching, the "Select province" placeholder row is hidden and the first match is highlighted
        function filter() {
            const query = input.value.trim().toLowerCase();
            let count = 0;
            panel.querySelectorAll('.option').forEach(option => {
                const match = !query || (option.dataset.value !== '' && option.textContent.toLowerCase().includes(query));
                option.hidden = !match;
                if (match) count++;
            });
            noResults.hidden = count > 0;
            highlight(query ? visibleOptions()[0] : null);
        }

        function close() {
            wrapper.classList.remove('open');
            chevron.classList.remove('rotate');
            trigger.focus();
        }

        // Runs after the trigger's own toggle handler: on opening, start with an empty search
        trigger.addEventListener('click', () => {
            if (!wrapper.classList.contains('open')) return;
            input.value = '';
            filter();
            setTimeout(() => input.focus(), 0);
        });

        input.addEventListener('input', filter);
        // Clicking in the search box must not reach the document "click outside closes dropdowns" handler
        input.addEventListener('click', e => e.stopPropagation());

        input.addEventListener('keydown', e => {
            const options = visibleOptions();
            const current = options.indexOf(panel.querySelector('.option.highlighted'));
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (!options.length) return;
                const next = e.key === 'ArrowDown' ? Math.min(current + 1, options.length - 1) : Math.max(current - 1, 0);
                highlight(options[next]);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const chosen = options[current] || (options.length === 1 ? options[0] : null);
                if (chosen) chosen.click();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                close();
            } else if (e.key === 'Tab') {
                close();
            }
        });
    });

    // Close dropdowns when clicking outside
    document.addEventListener('click', function() {
        suffixWrapper.classList.remove('open');
        suffixChevron.classList.remove('rotate');
        backSuffixWrapper.classList.remove('open');
        backSuffixChevron.classList.remove('rotate');
        backRelationshipWrapper.classList.remove('open');
        backRelationshipChevron.classList.remove('rotate');
        positionWrapper.classList.remove('open');
        positionChevron.classList.remove('rotate');
    });
    
    // New ID button - reset all fields
    const newIdBtn = document.getElementById('newIdBtn');
    if (newIdBtn) {
        newIdBtn.addEventListener('click', () => {
            document.querySelectorAll('input[type="text"], input[type="file"]').forEach(input => {
                if (input.type === 'file') {
                    input.value = '';
                } else {
                    input.value = '';
                }
            });
            document.querySelectorAll('select').forEach(select => select.value = '');
            positionSelect.value = 'SECURITY GUARD';
            // Only the form's own dropdowns (the edit pop-up has its own, outside .container)
            document.querySelectorAll('.container .select-wrapper').forEach(wrapper => {
                const select = wrapper.querySelector('select');
                wrapper.querySelector('.select-text').textContent = select.options[select.selectedIndex].textContent.trim();
            });
            setPhoneType('mobile');
            showIdNumberHint(false);
            [preview, sigPreview].forEach(img => img.style.display = 'none');
            document.querySelectorAll('.placeholder-text').forEach(el => el.style.display = 'block');
            positionOtherInput.style.display = 'none';
            showRelationshipOther(false, '');
            setStaffGroup('field');

            idPicBase64 = null;
            sigBase64 = null;
            dataUpdated = false;
            issuedControlNumber = '';
            lastGenerated.front = null;
            lastGenerated.back = null;

            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));
            document.querySelector('.tab-btn[data-tab="front"]').classList.add('active');
            document.getElementById('front-panel').classList.add('active');
            activeTab = 'front';
            
            checkReady();
            status.innerHTML = '<i class="fas fa-info-circle"></i> <span id="status-text">Ready for new ID - upload images for Front ID</span>';
            status.className = 'status info';
        });
    }
    
});


function updatePlaceholder(placeholder, hasImage) {
    if (hasImage) {
        placeholder.style.display = 'none';
    } else {
        placeholder.style.display = 'block';
    }
}


// Auto-uppercase all text inputs on front panel + auto-dot for middle initial
function setupAutoCapitalize() {
    const frontInputs = document.querySelectorAll('#front-panel input[type="text"]');
    frontInputs.forEach(input => {
        input.addEventListener('input', function (e) {
            // Skip middle initial and position-other (handled separately)
            if (input.id === 'middleInitial' || input.id === 'position-other') return;
            
            const cursorPos = e.target.selectionStart;
            const upperValue = e.target.value.toUpperCase();
            if (e.target.value !== upperValue) {
                e.target.value = upperValue;
                e.target.setSelectionRange(cursorPos, cursorPos);
            }
        });
    });

    // Middle Initial auto-dot (max 1 character)
    if (middleInitialInput) {
        middleInitialInput.addEventListener('input', function (e) {
            let value = e.target.value;
            // Limit to 1 character
            if (value.length > 1) {
                value = value.charAt(0);
            }
            // Auto-capitalize and add dot
            if (value.length > 0) {
                e.target.value = value.charAt(0).toUpperCase() + '.';
            }
        });
    }
}


// Auto-capitalize each word and auto-dot for back panel name fields
function setupBackNameFormatting() {
    // Helper to capitalize each word
    function capitalizeEachWord(value) {
        return value.toLowerCase().split(' ').map(word =>
            word.charAt(0).toUpperCase() + word.slice(1)
        ).join(' ');
    }

    // First Name auto-capitalize each word
    backFirstNameInput.addEventListener('input', function (e) {
        const cursorPos = e.target.selectionStart;
        const value = e.target.value;
        const capitalized = capitalizeEachWord(value);
        if (e.target.value !== capitalized) {
            const diff = capitalized.length - e.target.value.length;
            e.target.value = capitalized;
            e.target.setSelectionRange(cursorPos + diff, cursorPos + diff);
        }
    });

    // Surname auto-capitalize each word
    backSurnameInput.addEventListener('input', function (e) {
        const cursorPos = e.target.selectionStart;
        const value = e.target.value;
        const capitalized = capitalizeEachWord(value);
        if (e.target.value !== capitalized) {
            const diff = capitalized.length - e.target.value.length;
            e.target.value = capitalized;
            e.target.setSelectionRange(cursorPos + diff, cursorPos + diff);
        }
    });

    // Middle Initial auto-capitalize + add dot
    backMiddleInitialInput.addEventListener('input', function (e) {
        const value = e.target.value;
        if (value.length > 0) {
            let formatted = value.charAt(0).toUpperCase();
            if (!formatted.endsWith('.')) {
                formatted += '.';
            }
            if (e.target.value !== formatted) {
                e.target.value = formatted;
            }
        }
    });


    // Address lines: each word starts with a capital, and capitals typed on purpose stay (NHA, BLK, GSIS,
    // Caps Lock), so "balubad nha" becomes "Balubad NHA", not "Balubad Nha" (the owner, 2026-12-21)
    function capitalizeAddress(value) {
        return value.split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
    }
    for (const input of [backAddress1Input, backAddress2Input]) {
        input.addEventListener('input', function (e) {
            const cursorPos = e.target.selectionStart;
            const capitalized = capitalizeAddress(e.target.value);
            if (e.target.value !== capitalized) {
                e.target.value = capitalized;
                e.target.setSelectionRange(cursorPos, cursorPos);
            }
        });
    }
}

// ---------- ID number (pasted from the employee ID system) ----------

// Same clean-up and rules as normalize_id_number in main.rs: spaces dropped, uppercase, letters/digits with
// single dashes between them, at most 20 characters (so the QR on the back stays large and easy to scan)
const ID_NUMBER_MAX_LEN = 20;
function cleanIdNumber(value) {
    return String(value || '').replace(/\s+/g, '').toUpperCase();
}
function isValidIdNumber(id) {
    return id.length > 0 && id.length <= ID_NUMBER_MAX_LEN && /^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(id);
}

const ID_NUMBER_HINT = 'Printed on the front and in the QR code on the back. Letters, digits and dashes only.';
function showIdNumberHint(message) {
    idNumberHint.textContent = message || ID_NUMBER_HINT;
    idNumberHint.classList.toggle('error', !!message);
    idNumberInput.classList.toggle('invalid', !!message);
}

// Returns the cleaned ID number, or '' after showing what is wrong with it
function validateIdNumber() {
    const id = cleanIdNumber(idNumberInput.value);
    if (idNumberInput.value !== id) idNumberInput.value = id;
    if (!id) {
        showIdNumberHint('Paste the employee\'s ID number from the employee ID system.');
        return '';
    }
    if (!isValidIdNumber(id)) {
        showIdNumberHint(`Use letters, digits and dashes only (e.g. 260627PAM-0950), at most ${ID_NUMBER_MAX_LEN} characters.`);
        return '';
    }
    showIdNumberHint(false);
    return id;
}

idNumberInput.addEventListener('input', () => {
    const caret = idNumberInput.selectionStart;
    const before = idNumberInput.value;
    const cleaned = cleanIdNumber(before);
    if (before !== cleaned) {
        idNumberInput.value = cleaned;
        const removed = before.slice(0, caret).length - cleanIdNumber(before.slice(0, caret)).length;
        idNumberInput.setSelectionRange(caret - removed, caret - removed);
    }
    if (idNumberInput.classList.contains('invalid')) validateIdNumber();
});
idNumberInput.addEventListener('blur', () => { if (idNumberInput.value) validateIdNumber(); });

// ---------- Printing to the ID card printer (IDP SMART-51 with card flipper: prints both sides in one pass) ----------

const printBtn = document.getElementById('printBtn');
const printArea = document.getElementById('print-area');
const printerStatusBtn = document.getElementById('printerStatus');

// ---- Is the SMART-51 driver installed and the printer plugged in? (asked from Windows by Rust) ----

const PRINTER_STATES = {
    ready: { cls: 'ready', text: p => `${p.printer} ready`, title: p => `Connected: ${p.printer}. Click to check again.` },
    attention: { cls: 'warn', text: p => `Printer: ${p.detail}`, title: p => `${p.printer} is connected but Windows reports: ${p.detail}. Click to check again.` },
    disconnected: { cls: 'warn', text: () => 'Printer not connected', title: p => `The driver is installed (${p.printer}), but the printer is unplugged or turned off. Click to check again.` },
    never_connected: { cls: 'warn', text: () => 'Plug in the printer', title: p => `The driver is installed (${p.driver}), but the printer has not been connected yet. Plug in the USB cable and turn it on - Windows sets it up the first time. Click to check again.` },
    not_installed: { cls: 'error', text: () => 'Printer driver not installed', title: () => 'No SMART-51 printer found in Windows. Install the IDP SMART-51 Windows driver, then click to check again.' },
    unknown: { cls: 'unknown', text: () => 'Printer status unknown', title: p => `${p.error || 'Could not check the printer'}. Click to try again.` }
};

let printerStatus = { state: 'unknown' };
let printerCheck = null;

function renderPrinterStatus() {
    const config = PRINTER_STATES[printerStatus.state] || PRINTER_STATES.unknown;
    printerStatusBtn.className = `printer-status ${config.cls}`;
    printerStatusBtn.querySelector('.printer-status-text').textContent = config.text(printerStatus);
    printerStatusBtn.title = config.title(printerStatus);
}

// One check at a time; callers arriving meanwhile share the running one
function refreshPrinterStatus() {
    if (printerCheck) return printerCheck;
    printerStatusBtn.classList.add('checking');
    printerCheck = ipcRenderer.invoke('get-printer-status')
        .then(result => { printerStatus = result || { state: 'unknown' }; })
        .catch(err => { printerStatus = { state: 'unknown', error: String(err && err.message ? err.message : err) }; })
        .then(() => {
            renderPrinterStatus();
            printerCheck = null;
            return printerStatus;
        });
    return printerCheck;
}

// Message to show when printing is attempted without a ready printer ('' when it is ready)
function printerWarning(status) {
    switch (status.state) {
        case 'ready': return '';
        case 'attention': return `The printer reports "${status.detail}". Check it before printing.`;
        case 'disconnected': return 'The SMART-51 is not connected - plug in the USB cable and turn it on, then choose it in the print dialog.';
        case 'never_connected': return 'The SMART-51 driver is installed, but the printer has never been plugged in. Connect it by USB and turn it on - Windows finishes the setup the first time.';
        case 'not_installed': return 'The SMART-51 driver is not installed, so the card cannot go to the ID printer. Install the driver first.';
        default: return 'Could not check the ID printer. Make sure you choose the SMART-51 in the print dialog.';
    }
}

printerStatusBtn.addEventListener('click', refreshPrinterStatus);
refreshPrinterStatus();

// Re-check when coming back to the app (e.g. after installing the driver or plugging the printer in)
let lastPrinterFocusCheck = Date.now();
window.addEventListener('focus', () => {
    if (Date.now() - lastPrinterFocusCheck < 5000) return;
    lastPrinterFocusCheck = Date.now();
    refreshPrinterStatus();
});

// Prints card sides through the Windows print dialog, one CR80-size page per side (see @media print):
// [front, back] is one two-page job - with two-sided printing on, the printer puts page 2 on the back of the card.
// The printer is checked first; the dialog still opens either way, and the returned warning ('' if ready) is shown by the caller.
async function printCard(pages) {
    const warning = printerWarning(await refreshPrinterStatus());
    printArea.innerHTML = '';
    const images = pages.map(svgData => {
        const page = document.createElement('div');
        page.className = 'print-page';
        const img = new Image();
        img.src = svgData;
        img.alt = '';
        page.appendChild(img);
        printArea.appendChild(page);
        return img;
    });
    try {
        await Promise.all(images.map(img => img.decode())); // make sure the cards are drawn before the print snapshot
    } catch (err) {
        console.error('Card image could not be prepared for printing:', err);
    }
    // Wait until the print dialog is closed (Print and Cancel both end with "afterprint"). window.print()
    // normally blocks until then; the short fallback covers a WebView that returns early without the event.
    let printed = false;
    const dialogClosed = new Promise(resolve => {
        window.addEventListener('afterprint', () => { printed = true; resolve(); }, { once: true });
    });
    window.print();
    await Promise.race([dialogClosed, new Promise(resolve => setTimeout(resolve, 1000))]);
    if (!printed) console.warn('No afterprint event after window.print()');
    return warning;
}

window.addEventListener('afterprint', () => {
    printArea.innerHTML = '';
});

// ---- "Did the card print?" - the only way to know, since the dialog does not report Print vs Cancel ----

const printConfirmModal = document.getElementById('printConfirmModal');
let resolvePrintConfirm = null;

// what: 'card' (both sides), 'front' or 'back'
function askDidPrint(what) {
    document.getElementById('printConfirmTitle').textContent = what === 'card' ? 'Did the card print?' : `Did the ${what} of the card print?`;
    printConfirmModal.style.display = 'flex';
    document.getElementById('printConfirmYesBtn').focus();
    return new Promise(resolve => { resolvePrintConfirm = resolve; });
}

function closePrintConfirm(printed) {
    printConfirmModal.style.display = 'none';
    if (resolvePrintConfirm) resolvePrintConfirm(printed);
    resolvePrintConfirm = null;
}

document.getElementById('printConfirmYesBtn').addEventListener('click', () => closePrintConfirm(true));
document.getElementById('printConfirmNoBtn').addEventListener('click', () => closePrintConfirm(false));
printConfirmModal.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); closePrintConfirm(false); }
});

// What the bottom-bar Print button prints: both sides in one job once the front and back of the same card
// are downloaded, otherwise just this tab's side
function actionBarPrintJob() {
    const { front, back } = lastGenerated;
    if (front && back && front.control && front.control === back.control) {
        return { controlNumber: front.control, sides: [{ side: 'front', svg: front.svg }, { side: 'back', svg: back.svg }] };
    }
    const own = (activeTab === 'front' || activeTab === 'back') && lastGenerated[activeTab];
    return own ? { controlNumber: own.control, sides: [{ side: activeTab, svg: own.svg }] } : null;
}

function updatePrintButton() {
    if (activeTab !== 'front' && activeTab !== 'back') return;
    const job = actionBarPrintJob();
    const both = job && job.sides.length === 2;
    const side = activeTab === 'back' ? 'Back' : 'Front';
    printBtn.querySelector('span').textContent = both ? 'Print Both Sides' : `Print ${side}`;
    printBtn.disabled = !job;
    printBtn.title = both ? 'Print the front and back of the card in one go'
        : job ? `Print the ${side.toLowerCase()} only - download the other side too to print both at once`
        : 'Download the card first, then print it';
}

// Editing a tab after downloading makes its saved card out of date, so it has to be downloaded again before printing
['front', 'back'].forEach(tab => {
    const panel = document.getElementById(`${tab}-panel`);
    const invalidate = e => {
        // Typing in a dropdown's search box is not an edit to the card
        if (e && e.target.closest && e.target.closest('.select-search')) return;
        if (!lastGenerated[tab]) return;
        lastGenerated[tab] = null;
        updatePrintButton();
    };
    panel.addEventListener('input', invalidate);
    panel.addEventListener('change', invalidate);
    panel.addEventListener('click', e => {
        if (e.target.closest('.option, .seg-btn')) invalidate();
    });
});

// ---- Print log: every card side sent to the printer is recorded; reprints ask for a reason first ----

const reprintModal = document.getElementById('reprintModal');
const reprintConfirmBtn = document.getElementById('reprintConfirmBtn');
const reprintNote = document.getElementById('reprintNote');
const reasonButtons = reprintModal.querySelectorAll('.reason-btn');
let resolveReprint = null;
let chosenReason = '';

function formatPrintDate(iso) {
    const date = new Date(iso);
    return `${date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

// Resolves with the reason text ("Lost", "Other: left in bus"...) or null when the operator cancels.
// what: 'card' (both sides), 'front' or 'back'; previous: earlier print_log entries of those sides, newest first;
// sentOut: the transfer record when this card was sent to another PC to be printed there
function askReprintReason(what, previous, sentOut) {
    const counts = ['front', 'back']
        .map(side => [side, previous.filter(e => e.side === side).length])
        .filter(([, n]) => n > 0)
        .map(([side, n]) => `${side} ${n === 1 ? 'once' : `${n} times`}`)
        .join(', ');
    document.getElementById('reprintTitle').textContent = what === 'card' ? 'Reprint this card?' : `Reprint ${what} of this card?`;
    document.getElementById('reprintDescription').textContent = previous.length
        ? `This card was already sent to the printer (${counts}, last on ${formatPrintDate(previous[0].printedAt)}).` +
          ' Choose a reason for the reprint.'
        : `This card was sent to another PC to be printed there (on ${formatPrintDate(sentOut.transferredAt)}).` +
          ' Printing it here as well makes a duplicate card - continue only if the other PC did not print it, and choose a reason.';
    chosenReason = '';
    reasonButtons.forEach(btn => btn.classList.remove('active'));
    reprintNote.value = '';
    reprintConfirmBtn.disabled = true;
    reprintModal.style.display = 'flex';
    reasonButtons[0].focus();
    return new Promise(resolve => { resolveReprint = resolve; });
}

function closeReprint(result) {
    reprintModal.style.display = 'none';
    if (resolveReprint) resolveReprint(result);
    resolveReprint = null;
}

reasonButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        chosenReason = btn.dataset.reason;
        reasonButtons.forEach(b => b.classList.toggle('active', b === btn));
        reprintConfirmBtn.disabled = false;
        reprintNote.focus();
    });
});

reprintConfirmBtn.addEventListener('click', () => {
    const note = reprintNote.value.trim();
    closeReprint(note ? `${chosenReason}: ${note}` : chosenReason);
});
document.getElementById('reprintCancelBtn').addEventListener('click', () => closeReprint(null));
reprintModal.addEventListener('click', e => { if (e.target === reprintModal) closeReprint(null); });
reprintModal.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); closeReprint(null); }
    // Enter in the details box confirms; on a reason button Enter just picks that reason
    if (e.key === 'Enter' && e.target === reprintNote && !reprintConfirmBtn.disabled) reprintConfirmBtn.click();
});

// Prints one or both sides of a card as one job and logs each side once the operator confirms it printed.
// sides: [{ side: 'front'|'back', svg }] - front first, so with both sides the back is page 2.
// Returns { cancelled } when the reprint question was cancelled, { notPrinted } when the operator said it
// did not print (nothing is logged), otherwise { warning } ('' when the ID printer was ready).
async function printCardSides(controlNumber, sides) {
    const what = sides.length === 2 ? 'card' : sides[0].side;
    let reason = '';
    if (controlNumber) {
        try {
            const result = await ipcRenderer.invoke('get-print-history', controlNumber);
            const previous = (result.history || []).filter(entry => sides.some(s => s.side === entry.side));
            const sentOut = (result.transfers || []).find(t => t.direction === 'out');
            if (previous.length || sentOut) {
                reason = await askReprintReason(what, previous, sentOut);
                if (reason === null) return { cancelled: true };
            }
        } catch (err) {
            console.error('Could not read the print history:', err);
        }
    }

    const warning = await printCard(sides.map(s => s.svg));
    if (!(await askDidPrint(what))) return { notPrinted: true };

    if (controlNumber) {
        const printer = printerStatus.state === 'ready' ? printerStatus.printer : '';
        for (const { side } of sides) {
            try {
                const logged = await ipcRenderer.invoke('log-print', controlNumber, side, reason, printer);
                if (!logged.success) console.error('Print was not logged:', logged.error);
            } catch (err) {
                console.error('Print was not logged:', err);
            }
        }
        if (activeTab === 'records') loadRecords();
        if (activeTab === 'printlog') loadPrintLog();
    }
    return { warning };
}

printBtn.addEventListener('click', async () => {
    const job = actionBarPrintJob();
    if (!job) return;
    const { cancelled, notPrinted, warning } = await printCardSides(job.controlNumber, job.sides);
    if (cancelled) return;
    if (notPrinted) {
        status.innerHTML = '<i class="fas fa-info-circle"></i> <span id="status-text">Print cancelled or failed - nothing was recorded in the print log.</span>';
        status.className = 'status info';
        return;
    }
    if (warning) {
        status.innerHTML = `<i class="fas fa-exclamation-triangle"></i> <span id="status-text">${escapeHtml(warning)}</span>`;
        status.className = 'status error';
        return;
    }
    const printed = job.sides.length === 2 ? 'Front and back' : job.sides[0].side === 'back' ? 'Back' : 'Front';
    status.innerHTML = `<i class="fas fa-check-circle"></i> <span id="status-text">${printed} printed and recorded in the print log.</span>`;
    status.className = 'status success';
});

function checkReady() {
    updatePrintButton();
    if (activeTab === 'back') {
        downloadBtn.disabled = !dataUpdated;
    } else {
        downloadBtn.disabled = !dataUpdated;
    }
    const downloadSpan = downloadBtn.querySelector('span');
    if (downloadSpan) {
        downloadSpan.textContent = dataUpdated ? 'Download SVG for Corel' : 'Update Data First';
    }
}

// ---------- Contact number: Mobile (+63 9XX XXX XXXX) or Telephone ((02) 8XXX XXXX) ----------

const phoneInputBox = document.getElementById('phone-input');
const phonePrefix = document.getElementById('phone-prefix');
const phoneHint = document.getElementById('phone-hint');
const phoneTypeButtons = document.querySelectorAll('[data-phone-type]');
let phoneType = 'mobile';

const PHONE_TYPES = {
    mobile: {
        format: formatMobileInput,
        isValid: isValidMobileInput,
        placeholder: '917 123 4567',
        maxLength: 12,
        hint: '10-digit mobile number starting with 9',
        error: 'Must be 10 digits starting with 9, e.g. 917 123 4567'
    },
    landline: {
        format: formatLandlineInput,
        isValid: isValidLandlineInput,
        placeholder: '(02) 8123 4567',
        maxLength: 14,
        hint: 'Include the area code: (02) for Metro Manila, e.g. (032) for Cebu',
        error: 'Include the area code, e.g. (02) 8123 4567 or (032) 234 5678'
    }
};

// Put the caret back after the same number of digits it followed before reformatting
function caretAfterDigits(value, digitCount) {
    if (digitCount <= 0) return value.search(/\d/) === -1 ? value.length : value.search(/\d/);
    let seen = 0;
    for (let i = 0; i < value.length; i++) {
        if (/\d/.test(value[i]) && ++seen === digitCount) return i + 1;
    }
    return value.length;
}

function reformatContact(caretDigits) {
    const formatted = PHONE_TYPES[phoneType].format(backContactInput.value);
    const digitsBefore = backContactInput.value.replace(/\D/g, '').length;
    const digitsAfter = formatted.replace(/\D/g, '').length;
    backContactInput.value = formatted;
    // A pasted 0 / 63 prefix was dropped, so digit positions no longer line up - go to the end
    const caret = digitsAfter < digitsBefore ? formatted.length : caretAfterDigits(formatted, caretDigits);
    if (document.activeElement === backContactInput) backContactInput.setSelectionRange(caret, caret);
}

function showContactHint(showError) {
    const type = PHONE_TYPES[phoneType];
    phoneHint.textContent = showError ? type.error : type.hint;
    phoneHint.classList.toggle('error', showError);
    phoneInputBox.classList.toggle('invalid', showError);
}

// Empty is allowed (the card then shows the PHONE NUMBER placeholder)
function validateContactNumber() {
    const value = backContactInput.value.trim();
    const valid = !value || PHONE_TYPES[phoneType].isValid(value);
    showContactHint(!valid);
    return valid;
}

// Value sent to Rust: mobile as +63 9XX XXX XXXX (Rust prints +63 9XX-XXX-XXXX), telephone as typed
function getContactNumber() {
    const value = backContactInput.value.trim();
    if (!value) return '';
    return phoneType === 'mobile' ? `+63 ${value}` : value;
}

function setPhoneType(type) {
    phoneType = type;
    const config = PHONE_TYPES[type];
    phoneTypeButtons.forEach(btn => {
        const active = btn.dataset.phoneType === type;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', String(active));
    });
    phonePrefix.hidden = type !== 'mobile';
    backContactInput.placeholder = config.placeholder;
    backContactInput.maxLength = config.maxLength;
    // A mobile number means nothing as a landline (and vice versa), so only keep a number that fits the new type
    backContactInput.value = config.isValid(backContactInput.value) ? config.format(backContactInput.value) : '';
    showContactHint(false);
}

phoneTypeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        setPhoneType(btn.dataset.phoneType);
        backContactInput.focus();
    });
});

backContactInput.addEventListener('input', () => {
    const caretDigits = backContactInput.value.slice(0, backContactInput.selectionStart).replace(/\D/g, '').length;
    reformatContact(caretDigits);
    if (phoneInputBox.classList.contains('invalid')) validateContactNumber();
});

// Backspace right after a space or bracket deletes the digit before it instead of getting stuck
backContactInput.addEventListener('keydown', e => {
    if (e.key !== 'Backspace') return;
    const { selectionStart: start, selectionEnd: end, value } = backContactInput;
    if (start !== end || start === 0 || /\d/.test(value[start - 1])) return;
    e.preventDefault();
    const digitsBefore = value.slice(0, start).replace(/\D/g, '').length;
    if (digitsBefore === 0) return;
    const digits = value.replace(/\D/g, '');
    backContactInput.value = digits.slice(0, digitsBefore - 1) + digits.slice(digitsBefore);
    reformatContact(digitsBefore - 1);
});

// Paste is handled here because maxlength would cut "+63 917 123 4567" short before it is reformatted.
// A mobile number pasted while in Telephone mode switches to Mobile.
backContactInput.addEventListener('paste', e => {
    e.preventDefault();
    const pasted = (e.clipboardData || window.clipboardData).getData('text');
    if (phoneType === 'landline' && isValidMobileInput(pasted)) {
        backContactInput.value = pasted;
        setPhoneType('mobile');
        return;
    }
    const { selectionStart: start, selectionEnd: end, value } = backContactInput;
    backContactInput.value = value.slice(0, start) + pasted + value.slice(end);
    backContactInput.value = PHONE_TYPES[phoneType].format(backContactInput.value);
    if (phoneInputBox.classList.contains('invalid')) validateContactNumber();
});

backContactInput.addEventListener('blur', validateContactNumber);

// ID Picture handling
idPicInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (event) {
        idPicBase64 = event.target.result;
        preview.src = idPicBase64;
        preview.style.display = 'block';
        updatePlaceholder(idPlaceholder, true);
        checkReady();
    };
    reader.readAsDataURL(file);
});

sigInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (event) {
        sigBase64 = event.target.result;
        sigPreview.src = sigBase64;
        sigPreview.style.display = 'block';
        updatePlaceholder(sigPlaceholder, true);
        checkReady();
    };
    reader.readAsDataURL(file);
});

idDropArea.addEventListener('click', () => idPicInput.click());
sigDropArea.addEventListener('click', () => sigInput.click());

idDropArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    idDropArea.classList.add('dragover');
});

idDropArea.addEventListener('dragleave', () => {
    idDropArea.classList.remove('dragover');
});

idDropArea.addEventListener('drop', (e) => {
    e.preventDefault();
    idDropArea.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = function (event) {
            idPicBase64 = event.target.result;
            preview.src = idPicBase64;
            preview.style.display = 'block';
            updatePlaceholder(idPlaceholder, true);
            checkReady();
        };
        reader.readAsDataURL(file);
    }
});

sigDropArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    sigDropArea.classList.add('dragover');
});

sigDropArea.addEventListener('dragleave', () => {
    sigDropArea.classList.remove('dragover');
});

sigDropArea.addEventListener('drop', (e) => {
    e.preventDefault();
    sigDropArea.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = function (event) {
            sigBase64 = event.target.result;
            sigPreview.src = sigBase64;
            sigPreview.style.display = 'block';
            updatePlaceholder(sigPlaceholder, true);
            checkReady();
        };
        reader.readAsDataURL(file);
    }
});

updateBtn.addEventListener('click', () => {
    dataUpdated = true;
    status.innerHTML = '<i class="fas fa-check-circle"></i> <span id="status-text">Data updated! Ready to download.</span>';
    status.className = 'status success';
    checkReady();
});

downloadBtn.addEventListener('click', async () => {
    downloadBtn.disabled = true;
    status.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span id="status-text">Generating SVG...</span>';
    status.className = 'status loading';

    let data;

    if (activeTab === 'front') {
        // Front ID data - use other input if OTHERS selected
        let positionValue = positionInput.value.trim();
        if (positionValue === 'OTHERS' && positionOtherInput.value.trim()) {
            positionValue = positionOtherInput.value.trim();
        }
        const idNumber = validateIdNumber();
        if (!idNumber) {
            status.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span id="status-text">${escapeHtml(idNumberHint.textContent)}</span>`;
            status.className = 'status error';
            idNumberInput.focus();
            downloadBtn.disabled = false;
            return;
        }
        data = {
            idPicture: idPicBase64,
            signaturePicture: sigBase64,
            controlNumber: idNumber,
            // Downloading the same card again in this session regenerates it instead of being refused as a duplicate
            existingCard: idNumber === issuedControlNumber,
            lastName: lastNameInput.value.trim() || 'LAST NAME',
            suffix: suffixInput.value.trim(),
            firstName: firstNameInput.value.trim() || 'FIRST NAME',
            middleInitial: middleInitialInput.value.trim(),
            position: positionValue || 'SECURITY GUARD',
            staffGroup,
            isFront: true
        };
    } else {
        // The back is filed under the ID number of the front downloaded just before
        const typedId = cleanIdNumber(idNumberInput.value);
        if (!issuedControlNumber || typedId !== issuedControlNumber) {
            const message = !issuedControlNumber
                ? 'Download the Front ID first - the back is filed under its ID number.'
                : `The ID number on the Front tab (${typedId || 'empty'}) is not the one downloaded (${issuedControlNumber}). Download the Front ID again first.`;
            status.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span id="status-text">${escapeHtml(message)}</span>`;
            status.className = 'status error';
            downloadBtn.disabled = false;
            return;
        }
        if (!validateContactNumber()) {
            const message = phoneType === 'mobile'
                ? 'Contact number is not a valid mobile number - it must be 10 digits starting with 9, like +63 917 123 4567'
                : 'Contact number is not a valid telephone number - include the area code, like (02) 8123 4567 or (032) 234 5678';
            status.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span id="status-text">${message}</span>`;
            status.className = 'status error';
            backContactInput.focus();
            downloadBtn.disabled = false;
            return;
        }

        const relationshipValue = backRelationshipInput.value === 'OTHERS'
            ? backRelationshipOtherInput.value.trim()
            : backRelationshipInput.value.trim();
        if (backRelationshipInput.value === 'OTHERS' && !relationshipValue) {
            status.innerHTML = '<i class="fas fa-exclamation-circle"></i> <span id="status-text">Please specify the relationship (you chose Others).</span>';
            status.className = 'status error';
            backRelationshipOtherInput.focus();
            downloadBtn.disabled = false;
            return;
        }

        const frontLastName = lastNameInput.value.trim() || 'LAST NAME';
        const frontFirstName = firstNameInput.value.trim() || 'FIRST NAME';
        
        data = {
            name: ([
                backFirstNameInput.value.trim(),
                backMiddleInitialInput.value.trim(),
                backSurnameInput.value.trim(),
                backSuffixInput.value.trim()
            ].filter(Boolean).join(' ')).trim() || 'FULL NAME',
            addressLine1: backAddress1Input.value.trim() || '',
            addressLine2: backAddress2Input.value.trim() || '',
            relationship: relationshipValue || 'RELATIONSHIP',
            contact: getContactNumber() || 'PHONE NUMBER',
            surname: frontLastName,
            firstName: frontFirstName,
            isFront: false,
            controlNumber: issuedControlNumber
        };
    }

    try {
        const result = await ipcRenderer.invoke('generate-svg', data);
        if (result.success) {
            if (result.controlNumber) issuedControlNumber = result.controlNumber;
            // The back is filed under the ID number of the front
            lastGenerated[activeTab] = { svg: result.svgData, control: issuedControlNumber };
            updatePrintButton();
            status.innerHTML = `<i class="fas fa-check-circle"></i> <span id="status-text">SVG saved to: ${result.savePath}</span>`;
            status.className = 'status success';
        } else {
            status.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span id="status-text">Error: ${escapeHtml(result.error)}</span>`;
            status.className = 'status error';
        }
    } catch (err) {
        status.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span id="status-text">Error: ${err.message}</span>`;
        status.className = 'status error';
    }
    downloadBtn.disabled = false;
});

// Tab switching functionality
document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        // Remove active class from all tabs and panels
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));

        // Add active class to clicked tab and corresponding panel
        btn.classList.add('active');
        document.getElementById(btn.dataset.tab + '-panel').classList.add('active');

        // Update active tab tracker
        activeTab = btn.dataset.tab;

        // Update status message and button visibility
        const btnRow = document.querySelector('.btn-row');
        if (activeTab === 'records') {
            status.innerHTML = '<i class="fas fa-info-circle"></i> <span id="status-text">Viewing registered employee records</span>';
            if (btnRow) btnRow.style.display = 'none';
            loadRecords();
        } else if (activeTab === 'printlog') {
            status.innerHTML = '<i class="fas fa-info-circle"></i> <span id="status-text">Viewing the print log</span>';
            if (btnRow) btnRow.style.display = 'none';
            loadPrintLog();
        } else {
            status.innerHTML = '<i class="fas fa-info-circle"></i> <span id="status-text">Fill in the information and upload images</span>';
            if (btnRow) btnRow.style.display = 'flex';
        }
        status.className = 'status info';
        checkReady();
    });
    
    // Reset database button
    const resetRecordsBtn = document.getElementById('resetRecordsBtn');
    const resetModal = document.getElementById('resetModal');
    const resetPinModal = document.getElementById('resetPinModal');
    const modalCancelBtn = document.getElementById('modalCancelBtn');
    const modalConfirmBtn = document.getElementById('modalConfirmBtn');
    const resetPinCancelBtn = document.getElementById('resetPinCancelBtn');
    const resetPinConfirmBtn = document.getElementById('resetPinConfirmBtn');
    const resetPinInputs = document.getElementById('resetPinInputs');
    const resetPinError = document.getElementById('resetPinError');
    
    if (resetRecordsBtn && resetPinModal) {
        resetRecordsBtn.addEventListener('click', () => {
            resetPinError.textContent = '';
            const pinBoxes = resetPinInputs.querySelectorAll('.pin-box');
            pinBoxes.forEach(box => box.value = '');
            resetPinModal.style.display = 'flex';
            pinBoxes[0].focus();
        });
    }
    
    if (modalCancelBtn && resetModal) {
        modalCancelBtn.addEventListener('click', () => {
            resetModal.style.display = 'none';
        });
    }
    
    if (resetPinCancelBtn && resetPinModal) {
        resetPinCancelBtn.addEventListener('click', () => {
            resetPinModal.style.display = 'none';
        });
    }
    
    if (resetPinConfirmBtn && resetPinModal) {
        resetPinConfirmBtn.addEventListener('click', async () => {
            const pinBoxes = resetPinInputs.querySelectorAll('.pin-box');
            const pin = Array.from(pinBoxes).map(box => box.value).join('');
            
            if (pin.length !== 4) {
                resetPinError.textContent = 'Please enter a 4-digit PIN';
                return;
            }
            
            const result = await ipcRenderer.invoke('verify-pin', pin);
            if (result.success) {
                resetPinModal.style.display = 'none';
                resetModal.style.display = 'flex';
            } else {
                resetPinError.textContent = 'Incorrect PIN';
                pinBoxes.forEach(box => {
                    box.value = '';
                    box.classList.add('error');
                });
                setTimeout(() => {
                    pinBoxes.forEach(box => box.classList.remove('error'));
                }, 400);
                pinBoxes[0].focus();
            }
        });
    }
    
    if (modalConfirmBtn && resetModal) {
        modalConfirmBtn.addEventListener('click', async () => {
            resetModal.style.display = 'none';
            
            const result = await ipcRenderer.invoke('reset-database');
            if (result.success) {
                status.innerHTML = '<i class="fas fa-check-circle"></i> <span id="status-text">Database reset successfully</span>';
                status.className = 'status success';
                loadRecords();
            } else {
                status.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span id="status-text">Error resetting database: ${result.error}</span>`;
                status.className = 'status error';
            }
        });
    }
    
    if (resetPinInputs) {
        const pinBoxes = resetPinInputs.querySelectorAll('.pin-box');
        pinBoxes.forEach((box, index) => {
            box.addEventListener('input', function(e) {
                if (box.value.length === 1 && index < pinBoxes.length - 1) {
                    pinBoxes[index + 1].focus();
                }
                resetPinError.textContent = '';
            });

            box.addEventListener('keydown', function(e) {
                if (e.key === 'Backspace' && box.value === '' && index > 0) {
                    pinBoxes[index - 1].focus();
                }
                if (e.key === 'Enter') {
                    resetPinConfirmBtn.click();
                }
            });

            box.addEventListener('paste', function(e) {
                e.preventDefault();
                const paste = (e.clipboardData || window.clipboardData).getData('text').slice(0, 4);
                const digits = paste.replace(/\D/g, '').split('');
                digits.forEach((digit, i) => {
                    if (pinBoxes[i]) pinBoxes[i].value = digit;
                });
                if (digits.length > 0 && digits.length < 4) {
                    pinBoxes[digits.length].focus();
                } else if (digits.length === 4) {
                    resetPinConfirmBtn.click();
                }
            });
        });
    }
    
    const recordsSearchInput = document.getElementById('records-search');
    if (recordsSearchInput) {
        recordsSearchInput.addEventListener('input', function() {
            recordsSearchText = this.value;
            if (activeTab === 'records') {
                loadRecords();
            }
        });
    }
    
    const recordsTableHeaders = document.querySelectorAll('#records-table th[data-sort]');
    recordsTableHeaders.forEach(th => {
        th.addEventListener('click', function() {
            const column = this.dataset.sort;
            if (recordsSortColumn === column) {
                recordsSortDirection = recordsSortDirection === 'asc' ? 'desc' : 'asc';
            } else {
                recordsSortColumn = column;
                recordsSortDirection = 'asc';
            }
            if (activeTab === 'records') {
                loadRecords();
            }
        });
    });
});

async function loadRecords() {
    const recordsTableBody = document.querySelector('#records-table tbody');
    if (!recordsTableBody) return;
    
    try {
        const [records, printSummary] = await Promise.all([
            ipcRenderer.invoke('get-all-records'),
            ipcRenderer.invoke('get-print-summary').catch(() => ({}))
        ]);

        const mergedMap = new Map();
        
        records.forEach(r => {
            // Linked by control_number (the ID number); very old records by the former id_number column
            const id = r.control_number || r.id_number || 'UNKNOWN';
            if (!mergedMap.has(id)) {
                mergedMap.set(id, {
                    fullName: '',
                    emergencyName: '',
                    position: '',
                    address1: '',
                    address2: '',
                    relationship: '',
                    contact: '',
                    controlNumber: '',
                    createdAt: r.created_at,
                    hasFront: false,
                    hasBack: false
                });
            }
            
            const item = mergedMap.get(id);
            
            if (r.type === 'back') {
                item.emergencyName = item.emergencyName || r.employee_name || '';
                item.address1 = item.address1 || r.address1 || '';
                item.address2 = item.address2 || r.address2 || '';
                item.relationship = item.relationship || r.relationship || '';
                item.contact = item.contact || r.contact || '';
                item.controlNumber = item.controlNumber || r.control_number || '';
                item.hasBack = true;
            }
            
            if (r.type === 'front') {
                const frontName = [r.first_name, r.middle_initial, r.last_name, r.suffix].filter(Boolean).join(' ');
                item.fullName = item.fullName || frontName || '';
                item.position = item.position || r.position || '';
                item.controlNumber = item.controlNumber || r.control_number || '';
                item.hasFront = true;
            }

            if (!item.createdAt || new Date(r.created_at) < new Date(item.createdAt)) {
                item.createdAt = r.created_at;
            }
        });
        
        let mergedRecords = Array.from(mergedMap.values());

        // Times each side was sent to the printer (print_log), keyed by control number
        mergedRecords.forEach(r => {
            const printed = (r.controlNumber && printSummary[r.controlNumber]) || {};
            r.printFront = printed.front || 0;
            r.printBack = printed.back || 0;
            r.printCount = r.printFront + r.printBack;
            r.lastPrintedAt = printed.lastPrintedAt || '';
            r.sentOutAt = printed.sentOutAt || '';
            r.receivedFrom = printed.receivedFrom || '';
        });
        
        if (recordsSearchText.trim()) {
            const term = recordsSearchText.trim().toLowerCase();
            mergedRecords = mergedRecords.filter(r => {
                return [
                    r.fullName,
                    r.position,
                    r.emergencyName,
                    r.relationship,
                    r.contact,
                    r.address1,
                    r.address2,
                    r.controlNumber
                ].some(val => String(val || '').toLowerCase().includes(term));
            });
        }
        
        mergedRecords.sort((a, b) => {
            let aVal = a[recordsSortColumn];
            let bVal = b[recordsSortColumn];
            
            if (recordsSortColumn === 'printCount') {
                aVal = a.printCount;
                bVal = b.printCount;
            } else if (recordsSortColumn === 'no') {
                aVal = 0;
                bVal = 0;
            } else if (recordsSortColumn === 'createdAt') {
                aVal = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                bVal = b.createdAt ? new Date(b.createdAt).getTime() : 0;
            } else {
                aVal = String(aVal || '').toLowerCase();
                bVal = String(bVal || '').toLowerCase();
            }
            
            if (aVal < bVal) return recordsSortDirection === 'asc' ? -1 : 1;
            if (aVal > bVal) return recordsSortDirection === 'asc' ? 1 : -1;
            return 0;
        });
        
        recordsTableBody.innerHTML = '';
        const recordsCount = document.getElementById('records-count');
        if (recordsCount) recordsCount.textContent = mergedRecords.length;

        if (mergedRecords.length === 0) {
            if (recordsSearchText.trim()) {
                showRecordsEmpty('No matching records', `Nothing matches "${recordsSearchText.trim()}".`);
            } else {
                showRecordsEmpty('No records yet', 'Generated IDs will appear here.');
            }
            updateSortIndicators();
            return;
        }
        hideRecordsEmpty();

        const dash = '<span class="cell-empty">—</span>';
        const cell = value => value ? escapeHtml(value) : dash;

        mergedRecords.forEach((r, idx) => {
            const tr = document.createElement('tr');
            const created = r.createdAt ? new Date(r.createdAt) : null;
            const address = [r.address1, r.address2].filter(Boolean).map(escapeHtml).join('<br>');
            tr.innerHTML = `
                <td class="cell-num">${idx + 1}</td>
                <td>${created ? `${created.toLocaleDateString()}<span class="cell-sub">${created.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>` : dash}</td>
                <td class="cell-name">${cell(r.fullName)}</td>
                <td>${cell(r.position)}</td>
                <td>${r.controlNumber ? `<span class="control-chip">${escapeHtml(r.controlNumber)}</span>` : dash}</td>
                <td class="cell-cards">${r.hasFront ? '<span class="card-chip front">Front</span>' : ''}${r.hasBack ? '<span class="card-chip back">Back</span>' : ''}</td>
                <td class="cell-printed">${r.printCount
                    ? `<span class="printed-count${r.printFront > 1 || r.printBack > 1 ? ' reprinted' : ''}" title="Front ${r.printFront}× · Back ${r.printBack}×">`
                        + `<i class="fas fa-print"></i> F${r.printFront} · B${r.printBack}</span>`
                        + `<span class="cell-sub">${escapeHtml(new Date(r.lastPrintedAt).toLocaleDateString([], { day: 'numeric', month: 'short' }))}</span>`
                    : r.sentOutAt
                        ? `<span class="badge badge-transfer" title="Sent to another PC to be printed there"><i class="fas fa-file-export"></i> Sent to other PC</span>`
                            + `<span class="cell-sub">${escapeHtml(new Date(r.sentOutAt).toLocaleDateString([], { day: 'numeric', month: 'short' }))}</span>`
                        : '<span class="cell-empty">Not printed</span>'}${r.receivedFrom
                    ? `<span class="cell-sub" title="Received from another PC"><i class="fas fa-file-import"></i> from ${escapeHtml(r.receivedFrom)}</span>`
                    : ''}</td>
                <td class="emergency-cell cell-name">${cell(r.emergencyName)}</td>
                <td class="emergency-cell">${r.relationship ? `<span class="badge badge-relationship">${escapeHtml(r.relationship)}</span>` : dash}</td>
                <td class="emergency-cell">${cell(r.contact)}</td>
                <td class="emergency-cell cell-address">${address || dash}</td>
                <td class="cell-actions">
                    <button class="view-btn" data-control="${escapeHtml(r.controlNumber)}" data-name="${escapeHtml(r.fullName || r.emergencyName)}"
                        ${r.controlNumber ? '' : 'disabled title="No ID number"'}>
                        <i class="fas fa-eye"></i> View
                    </button>
                </td>
            `;
            recordsTableBody.appendChild(tr);
        });

        updateSortIndicators();
    } catch (err) {
        console.error('Failed to load records:', err);
        showRecordsEmpty('Could not load records', String(err && err.message ? err.message : err));
        updateSortIndicators();
    }
}

// ---------- ID preview (Records > View) ----------

const previewModal = document.getElementById('previewModal');
const previewTitle = document.getElementById('previewTitle');
const previewControl = document.getElementById('previewControl');
const previewFront = document.getElementById('previewFront');
const previewBack = document.getElementById('previewBack');
const previewFolderBtn = document.getElementById('previewFolderBtn');
const printFrontBtn = document.getElementById('printFrontBtn');
const printBackBtn = document.getElementById('printBackBtn');
const printBothBtn = document.getElementById('printBothBtn');
const paperCopyBtn = document.getElementById('paperCopyBtn');
let previewControlNumber = '';
let previewCards = { front: null, back: null };

function resetPreviewPrinting(cards) {
    previewCards = cards;
    printFrontBtn.disabled = !cards.front;
    printBackBtn.disabled = !cards.back;
    printBothBtn.disabled = !(cards.front && cards.back);
    paperCopyBtn.disabled = !(cards.front && cards.back);
    showPrintWarning('');
    showPaperCopyNotice('');
}

function setPreviewFrame(frame, state, side) {
    if (state === 'loading') {
        frame.innerHTML = '<div class="preview-placeholder"><i class="fas fa-spinner fa-spin"></i><span>Loading...</span></div>';
    } else if (state && state.svgData) {
        // <img> renders the SVG without running anything inside it
        frame.innerHTML = '';
        const img = document.createElement('img');
        img.src = state.svgData;
        img.alt = `${side} ID`;
        img.title = state.path;
        frame.appendChild(img);
    } else {
        frame.innerHTML = `<div class="preview-placeholder"><i class="fas fa-file-excel"></i><span>${side} ID not generated yet, or its file was moved</span></div>`;
    }
}

async function openCardPreview(controlNumber, name) {
    previewControlNumber = controlNumber;
    previewTitle.textContent = name || 'ID Preview';
    previewControl.textContent = controlNumber;
    setPreviewFrame(previewFront, 'loading', 'Front');
    setPreviewFrame(previewBack, 'loading', 'Back');
    resetPreviewPrinting({ front: null, back: null });
    previewModal.style.display = 'flex';
    document.getElementById('previewCloseBtn').focus();

    try {
        const result = await ipcRenderer.invoke('get-card-preview', controlNumber);
        if (previewControlNumber !== controlNumber) return; // another record was opened meanwhile
        if (!result.success) throw new Error(result.error);
        setPreviewFrame(previewFront, result.front, 'Front');
        setPreviewFrame(previewBack, result.back, 'Back');
        previewFolderBtn.disabled = !result.front && !result.back;
        resetPreviewPrinting({ front: result.front && result.front.svgData, back: result.back && result.back.svgData });
        loadPrintHistory(controlNumber);
    } catch (err) {
        const message = `<div class="preview-placeholder error"><i class="fas fa-exclamation-circle"></i><span>${escapeHtml(err.message || err)}</span></div>`;
        previewFront.innerHTML = message;
        previewBack.innerHTML = '';
        previewFolderBtn.disabled = true;
    }
}

function showPrintWarning(warning) {
    document.getElementById('printWarningText').textContent = warning;
    document.getElementById('printWarning').hidden = !warning;
}

// Edit is locked for a card sent to another PC: lock icon + a tooltip on hover explaining why
function setEditLocked(locked) {
    const btn = document.getElementById('previewEditBtn');
    const tip = document.getElementById('previewEditTip');
    btn.disabled = locked;
    btn.innerHTML = locked ? '<i class="fas fa-lock"></i> Edit' : '<i class="fas fa-pen"></i> Edit';
    btn.title = locked ? '' : 'Correct a misspelling or update details - the ID number stays the same';
    tip.classList.toggle('has-tip', locked);
    tip.dataset.tip = locked
        ? 'Editing is locked: this card was sent to another PC for printing. Correct it on that PC.'
        : '';
}

// Print history of the card shown in the preview, newest first
async function loadPrintHistory(controlNumber) {
    const list = document.getElementById('printHistoryList');
    list.innerHTML = '';
    try {
        const result = await ipcRenderer.invoke('get-print-history', controlNumber);
        if (previewControlNumber !== controlNumber) return;
        const history = result.history || [];
        const sentOut = (result.transfers || []).some(t => t.direction === 'out');
        setEditLocked(sentOut);
        const edits = (result.edits || []).map(e => `
            <li>
                <span class="badge badge-edit"><i class="fas fa-pen"></i> Edited</span>
                <span class="print-history-date">${escapeHtml(formatPrintDate(e.editedAt))}</span>
                <span class="print-history-reason">${escapeHtml(e.field)}: ${escapeHtml(e.oldValue || '—')} → ${escapeHtml(e.newValue || '—')}</span>
            </li>`);
        if (!history.length && !edits.length) {
            list.innerHTML = '<li class="print-history-empty">Not printed yet</li>';
            return;
        }
        list.innerHTML = edits.join('') + history.map(entry => `
            <li>
                <span class="card-chip ${entry.side === 'back' ? 'back' : 'front'}">${entry.side === 'back' ? 'Back' : 'Front'}</span>
                <span class="print-history-date">${escapeHtml(formatPrintDate(entry.printedAt))}</span>
                ${entry.isReprint
                    ? `<span class="badge badge-rehire">Reprint</span>${entry.reason ? `<span class="print-history-reason">${escapeHtml(entry.reason)}</span>` : ''}`
                    : '<span class="badge badge-muted">First print</span>'}
                ${entry.printer ? `<span class="print-history-printer"><i class="fas fa-print"></i> ${escapeHtml(entry.printer)}</span>` : ''}
            </li>`).join('');
    } catch (err) {
        list.innerHTML = `<li class="print-history-empty">Could not load print history: ${escapeHtml(err.message || err)}</li>`;
    }
}

// Prints from the preview: both sides in one job (the printer flips the card), or a single side
async function printFromPreview(sides) {
    const { cancelled, notPrinted, warning } = await printCardSides(previewControlNumber, sides);
    if (cancelled) return;
    showPrintWarning(notPrinted ? 'Print cancelled or failed - nothing was recorded in the print log.' : warning);
    if (!notPrinted) loadPrintHistory(previewControlNumber);
}

printBothBtn.addEventListener('click', () => {
    if (previewCards.front && previewCards.back) {
        printFromPreview([{ side: 'front', svg: previewCards.front }, { side: 'back', svg: previewCards.back }]);
    }
});
printFrontBtn.addEventListener('click', () => {
    if (previewCards.front) printFromPreview([{ side: 'front', svg: previewCards.front }]);
});
printBackBtn.addEventListener('click', () => {
    if (previewCards.back) printFromPreview([{ side: 'back', svg: previewCards.back }]);
});

// ---------- Paper copy (PDF): front above back on Letter, each at real card size (src-tauri/src/paper.rs) ----------
// Each saved SVG is drawn by this window (the same picture as the preview, with the installed fonts) at
// 600 dots per inch, as a JPEG; the app places both on the page. Not a card print: nothing is logged.

const PAPER_COPY_DPI = 600;

function showPaperCopyNotice(text) {
    document.getElementById('paperCopyNoticeText').textContent = text;
    document.getElementById('paperCopyNotice').hidden = !text;
}

function cardToJpeg(svgDataUrl) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(2.125 * PAPER_COPY_DPI);
            canvas.height = Math.round(3.375 * PAPER_COPY_DPI);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.95).split(',')[1]);
        };
        img.onerror = () => reject(new Error('The card picture could not be drawn'));
        img.src = svgDataUrl;
    });
}

paperCopyBtn.addEventListener('click', async () => {
    if (!(previewCards.front && previewCards.back)) return;
    const label = paperCopyBtn.innerHTML;
    paperCopyBtn.disabled = true;
    paperCopyBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
    showPrintWarning('');
    try {
        const [front, back] = await Promise.all([cardToJpeg(previewCards.front), cardToJpeg(previewCards.back)]);
        const result = await ipcRenderer.invoke('save-paper-copy', previewControlNumber, front, back);
        if (!result.success) throw new Error(result.error);
        showPaperCopyNotice(`Paper copy saved (shown in File Explorer): ${result.path}. Print it at Actual size (100%) on Letter paper.`);
    } catch (err) {
        showPaperCopyNotice('');
        showPrintWarning(`Paper copy not saved: ${err.message || err}`);
    } finally {
        paperCopyBtn.innerHTML = label;
        paperCopyBtn.disabled = !(previewCards.front && previewCards.back);
    }
});

// ---------- Scan an ID card's QR code (camera) ----------
// The QR on the back holds the ID number, e.g. 260921ANG-5518-RH. The Scan button is only usable when
// a camera is connected; it is re-checked whenever a device is plugged in or removed.

const scanBtn = document.getElementById('scanQrBtn');
const scanTip = document.getElementById('scanTip');
const scanModal = document.getElementById('scanModal');
const scanVideo = document.getElementById('scanVideo');
const scanStatusBox = document.getElementById('scanStatus');
const scanManual = document.getElementById('scanManual');
const scanRetryBtn = document.getElementById('scanRetryBtn');
const scanCanvas = document.createElement('canvas');
const CONTROL_NUMBER_PATTERN = /^\d{6}[A-Z]{3}-\d{4}(-RH)?$/;
let scanStream = null;
let scanTimer = null;
let scanBusy = false;

function setScanAvailable(available) {
    scanBtn.disabled = !available;
    scanBtn.innerHTML = available ? '<i class="fas fa-qrcode"></i> Scan QR' : '<i class="fas fa-lock"></i> Scan QR';
    scanTip.classList.toggle('has-tip', !available);
    scanTip.dataset.tip = available ? '' : 'No camera found – connect a webcam to scan ID cards.\nA USB QR scanner still works in the search box.';
}

async function detectCamera() {
    let available = false;
    try {
        if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
            const devices = await navigator.mediaDevices.enumerateDevices();
            available = devices.some(d => d.kind === 'videoinput');
        }
    } catch (err) {
        console.warn('Could not list cameras:', err);
    }
    setScanAvailable(available && typeof window.jsQR === 'function');
}

if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', detectCamera);
}
detectCamera();

function setScanStatus(text, kind) {
    scanStatusBox.textContent = text;
    scanStatusBox.className = 'scan-status' + (kind ? ' ' + kind : '');
}

function stopCamera() {
    clearInterval(scanTimer);
    scanTimer = null;
    if (scanStream) scanStream.getTracks().forEach(track => track.stop()); // turns the camera light off
    scanStream = null;
    scanVideo.srcObject = null;
}

// Unsharp mask + contrast stretch (greyscale, in place): helps a slightly out-of-focus webcam picture
function sharpenForScan(d, w, h) {
    const n = w * h, r = 3, g = new Float32Array(n), tmp = new Float32Array(n), blur = new Float32Array(n);
    for (let i = 0; i < n; i++) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
    const at = (v, max) => Math.min(max - 1, Math.max(0, v));
    for (let y = 0; y < h; y++) { // box blur, rows then columns
        let s = 0;
        for (let x = -r; x <= r; x++) s += g[y * w + at(x, w)];
        for (let x = 0; x < w; x++) { tmp[y * w + x] = s / (2 * r + 1); s += g[y * w + at(x + r + 1, w)] - g[y * w + at(x - r, w)]; }
    }
    for (let x = 0; x < w; x++) {
        let s = 0;
        for (let y = -r; y <= r; y++) s += tmp[at(y, h) * w + x];
        for (let y = 0; y < h; y++) { blur[y * w + x] = s / (2 * r + 1); s += tmp[at(y + r + 1, h) * w + x] - tmp[at(y - r, h) * w + x]; }
    }
    let lo = 255, hi = 0;
    for (let i = 0; i < n; i++) { const v = g[i] + 1.5 * (g[i] - blur[i]); g[i] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
    const k = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < n; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = Math.max(0, Math.min(255, (g[i] - lo) * k));
}

// Reads one frame. The card's QR is only 1.3 cm wide, so on a laptop webcam it is small and often a bit
// blurry. Each frame tries the next of these (all cycle within one second):
//   centre square at full camera resolution / centre enlarged 2x / centre enlarged 3x /
//   centre enlarged 2x and sharpened / whole picture (card off-centre)
// Both polarities are tried, and jsQR also reads mirrored codes.
const SCAN_PASSES = [
    { part: 0.8, zoom: 1 },
    { part: 0.4, zoom: 2 },
    { part: 0.3, zoom: 3 },
    { part: 0.4, zoom: 2, sharpen: true },
    { part: 0, zoom: 1 }
];
let scanTick = 0;
function readFrame() {
    if (scanBusy || scanVideo.readyState < 2 || !scanVideo.videoWidth) return;
    const vw = scanVideo.videoWidth;
    const vh = scanVideo.videoHeight;
    const pass = SCAN_PASSES[scanTick++ % SCAN_PASSES.length];
    let sx = 0, sy = 0, sw = vw, sh = vh;
    if (pass.part) {
        const side = Math.round(Math.min(vw, vh) * pass.part);
        sx = Math.round((vw - side) / 2);
        sy = Math.round((vh - side) / 2);
        sw = sh = side;
    }
    const scale = Math.min(pass.zoom, 1280 / sw); // only very large (4K) frames are reduced
    const w = Math.round(sw * scale);
    const h = Math.round(sh * scale);
    scanCanvas.width = w;
    scanCanvas.height = h;
    const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(scanVideo, sx, sy, sw, sh, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    if (pass.sharpen) sharpenForScan(img.data, w, h);
    const code = window.jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) handleScanned(code.data);
    else if (scanTick === 50 && !scanBusy) { // ~10 s without a read
        setScanStatus(`Still looking (camera ${vw}x${vh}). Laptop cameras blur up close: try 20-30 cm away, `
            + 'tilt the card to remove glare, add light, or type the ID number below.', 'warn');
    }
}

// Webcams that support it are switched to continuous autofocus, which keeps a close-up card sharp
async function enableAutofocus(stream) {
    try {
        const track = stream.getVideoTracks()[0];
        const modes = (track.getCapabilities && track.getCapabilities().focusMode) || [];
        if (modes.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    } catch (err) {
        console.warn('Autofocus not available:', err);
    }
}

async function startCamera() {
    stopCamera();
    scanRetryBtn.hidden = true;
    setScanStatus('Starting camera...');
    try {
        scanStream = await navigator.mediaDevices.getUserMedia({
            // highest resolution the webcam offers (up to 1080p): more pixels on the small QR
            video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
            audio: false
        });
        if (scanModal.style.display === 'none') { stopCamera(); return; } // closed while starting
        enableAutofocus(scanStream);
        // a front (laptop) camera is shown like a mirror, as the Windows Camera app does; reading is unaffected
        const facing = (scanStream.getVideoTracks()[0].getSettings() || {}).facingMode;
        scanVideo.classList.toggle('mirrored', facing !== 'environment');
        scanVideo.srcObject = scanStream;
        await scanVideo.play();
        scanTick = 0;
        setScanStatus('Hold the back of the ID card about 15-25 cm from the camera, with the QR inside the frame. Keep it steady - good light helps.');
        scanTimer = setInterval(readFrame, 200);
    } catch (err) {
        stopCamera();
        const name = err && err.name;
        setScanStatus(name === 'NotAllowedError'
            ? 'Camera access was blocked. Allow the camera for this app, then try again.'
            : name === 'NotFoundError' || name === 'OverconstrainedError'
                ? 'No camera found. Connect a webcam, or type the ID number below.'
                : name === 'NotReadableError'
                    ? 'The camera is being used by another program. Close it, then try again.'
                    : `Could not start the camera: ${err.message || err}`, 'error');
        scanRetryBtn.hidden = false;
        detectCamera();
    }
}

async function handleScanned(raw) {
    const text = String(raw).trim().toUpperCase();
    if (!CONTROL_NUMBER_PATTERN.test(text)) {
        setScanStatus(`That QR code is not an OSSI ID card ("${text.slice(0, 40)}").`, 'warn');
        return; // keep scanning
    }
    scanBusy = true;
    try {
        const result = await ipcRenderer.invoke('find-card', text);
        if (result.found) {
            closeScanner();
            await openCardPreview(result.controlNumber, result.name);
        } else {
            stopCamera();
            setScanStatus(`Card ${text} is not in the records on this PC.`, 'error');
            scanRetryBtn.hidden = false;
        }
    } catch (err) {
        setScanStatus(`Could not look up the card: ${err.message || err}`, 'error');
    } finally {
        scanBusy = false;
    }
}

function openScanner() {
    scanManual.value = '';
    scanModal.style.display = 'flex';
    startCamera();
}

function closeScanner() {
    stopCamera();
    scanModal.style.display = 'none';
}

scanBtn.addEventListener('click', openScanner);
scanRetryBtn.addEventListener('click', startCamera);
document.getElementById('scanDoneBtn').addEventListener('click', closeScanner);
document.getElementById('scanCloseBtn').addEventListener('click', closeScanner);
scanModal.addEventListener('click', e => { if (e.target === scanModal) closeScanner(); });
scanModal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeScanner(); } });
scanManual.addEventListener('keydown', e => {
    if (e.key === 'Enter' && scanManual.value.trim()) handleScanned(scanManual.value);
});

// ---------- Edit a saved card (same ID number, every change logged) ----------

const previewEditBtn = document.getElementById('previewEditBtn');
const editModal = document.getElementById('editModal');
const editSaveBtn = document.getElementById('editSaveBtn');
let editingCard = null;
let replacedImages = {};

function fillSelect(select, options, current) {
    const values = options.slice();
    if (current && !values.some(o => o.value === current)) values.push({ value: current, label: current });
    select.innerHTML = values.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
    select.value = current || '';
    if (select.refreshCustom) select.refreshCustom();
}

// Turns a plain <select> into the app's custom dropdown (same look and rotating chevron as the Front/Back
// forms). The <select> stays as the hidden value holder, so .value and 'change' work as before.
function makeCustomSelect(select) {
    const wrapper = select.closest('.edit-chevron');
    wrapper.className = 'select-wrapper edit-custom';
    select.classList.add('hidden-select');
    const trigger = document.createElement('div');
    trigger.className = 'select-trigger';
    trigger.tabIndex = 0;
    trigger.innerHTML = '<span class="select-text"></span><img src="../icons/chevron.png" class="chevron" alt="">';
    const panel = document.createElement('div');
    panel.className = 'select-options';
    wrapper.insertBefore(trigger, select);
    wrapper.appendChild(panel);
    const chevron = trigger.querySelector('.chevron');

    const close = () => { wrapper.classList.remove('open'); chevron.classList.remove('rotate'); };
    select.refreshCustom = () => {
        const options = [...select.options];
        panel.innerHTML = options.map(o =>
            `<div class="option${o.value === select.value ? ' selected' : ''}" data-value="${escapeHtml(o.value)}">${escapeHtml(o.textContent)}</div>`).join('');
        const chosen = options[select.selectedIndex];
        trigger.querySelector('.select-text').textContent = chosen ? chosen.textContent : '';
        // grey only when nothing is chosen (e.g. Suffix "None"), like the forms' dropdowns
        trigger.classList.toggle('is-placeholder', select.value === '');
    };
    select.closeCustom = close;

    trigger.addEventListener('click', e => {
        e.stopPropagation();
        const opening = !wrapper.classList.contains('open');
        document.querySelectorAll('#editModal .select-wrapper.open').forEach(w => w.querySelector('select').closeCustom());
        if (opening) { wrapper.classList.add('open'); chevron.classList.add('rotate'); }
    });
    panel.addEventListener('click', e => {
        const option = e.target.closest('.option');
        if (!option) return;
        e.stopPropagation();
        select.value = option.dataset.value;
        select.refreshCustom();
        close();
        select.dispatchEvent(new Event('change', { bubbles: true }));
        trigger.focus();
    });
    document.addEventListener('click', close);
    select.refreshCustom();
}

['edit-suffix', 'edit-position', 'edit-relationship'].forEach(id => makeCustomSelect(document.getElementById(id)));

// "Please specify" box under Position, only when OTHERS is chosen
function syncEditPositionOther() {
    const other = document.getElementById('edit-position-other');
    other.hidden = document.getElementById('edit-position').value !== 'OTHERS';
}

// Lost card contact in Edit: the card's own choice, following a changed position like the Front ID form
let editStaffGroup = 'field';
function setEditStaffGroup(group) {
    editStaffGroup = group === 'office' ? 'office' : 'field';
    showStaffGroup(document.querySelectorAll('#edit-staff-group [data-staff-group]'), document.getElementById('edit-staff-group-hint'), editStaffGroup);
}
document.querySelectorAll('#edit-staff-group [data-staff-group]').forEach(btn =>
    btn.addEventListener('click', () => setEditStaffGroup(btn.dataset.staffGroup)));

document.getElementById('edit-position').addEventListener('change', () => {
    setEditStaffGroup(groupForPosition(document.getElementById('edit-position').value));
    syncEditPositionOther();
    if (!document.getElementById('edit-position-other').hidden) document.getElementById('edit-position-other').focus();
});

// "Please specify" box under Relationship, only when Others is chosen
function syncEditRelationshipOther() {
    document.getElementById('edit-relationship-other').hidden = document.getElementById('edit-relationship').value !== 'OTHERS';
}

document.getElementById('edit-relationship').addEventListener('change', () => {
    syncEditRelationshipOther();
    const other = document.getElementById('edit-relationship-other');
    if (!other.hidden) other.focus();
});

function setEditImage(img, dataUrl) {
    img.src = dataUrl || '';
    img.parentElement.classList.toggle('empty', !dataUrl);
}

async function openEditModal() {
    if (!previewControlNumber) return;
    const controlNumber = previewControlNumber;
    document.getElementById('editError').textContent = '';
    replacedImages = {};
    try {
        const result = await ipcRenderer.invoke('get-card-for-edit', controlNumber);
        if (!result.success) throw new Error(result.error);
        const card = result.card;
        if (card.sentOut) throw new Error(card.sentOutMessage);
        editingCard = card;
        document.getElementById('editTitle').textContent = `Edit card ${card.front.firstName} ${card.front.lastName}`.trim();
        document.getElementById('editLocked').innerHTML = `
            <span class="edit-locked-item"><i class="fas fa-lock"></i> ID No. <span class="control-chip">${escapeHtml(card.controlNumber)}</span></span>
            <span class="edit-locked-note">The ID number identifies the card (QR code, print log). If it is wrong, make a new card.</span>`;
        for (const key of ['lastName', 'firstName', 'middleInitial']) {
            document.getElementById('edit-' + key).value = card.front[key] || '';
        }
        fillSelect(document.getElementById('edit-suffix'),
            [...document.querySelectorAll('#suffix option')].map(o => ({ value: o.value.trim(), label: o.textContent.trim() })),
            card.front.suffix);
        // Same positions as the Front ID form; a custom one shows as OTHERS + its text, like on that form
        const positions = [...document.querySelectorAll('#position option')].map(o => ({ value: o.value, label: o.textContent.trim() }));
        const current = (card.front.position || '').toUpperCase();
        const listed = positions.some(p => p.value === current && p.value !== 'OTHERS');
        fillSelect(document.getElementById('edit-position'), positions, listed ? current : 'OTHERS');
        document.getElementById('edit-position-other').value = listed ? '' : current;
        syncEditPositionOther();
        setEditStaffGroup(card.front.staffGroup || groupForPosition(card.front.position));
        setEditImage(document.getElementById('edit-photo'), card.idPicture);
        setEditImage(document.getElementById('edit-signature'), card.signaturePicture);

        const backSection = document.getElementById('editBackSection');
        backSection.hidden = !card.back;
        if (card.back) {
            for (const key of ['emergencyName', 'contact', 'address1', 'address2']) {
                document.getElementById('edit-' + key).value = card.back[key] || '';
            }
            // Same list as the Back ID form; one not on it shows as Others + its own words, like Position
            const relationships = [...document.querySelectorAll('#back-relationship option')]
                .filter(o => o.value).map(o => ({ value: o.value, label: o.textContent.trim() }));
            const relationship = card.back.relationship || '';
            const listedRelationship = !relationship || relationships.some(r => r.value === relationship && r.value !== 'OTHERS');
            fillSelect(document.getElementById('edit-relationship'), relationships, listedRelationship ? relationship : 'OTHERS');
            document.getElementById('edit-relationship-other').value = listedRelationship ? '' : relationship;
            syncEditRelationshipOther();
        }
        editModal.style.display = 'flex';
        document.getElementById('edit-lastName').focus();
    } catch (err) {
        showPrintWarning(err.message || String(err));
    }
}

function closeEditModal() {
    editModal.style.display = 'none';
    editingCard = null;
    replacedImages = {};
}

function readImageFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('The image could not be read'));
        reader.readAsDataURL(file);
    });
}

[['edit-photo-file', 'edit-photo', 'idPicture'], ['edit-signature-file', 'edit-signature', 'signaturePicture']].forEach(([inputId, imgId, key]) => {
    document.getElementById(inputId).addEventListener('change', async e => {
        const file = e.target.files[0];
        if (!file) return;
        replacedImages[key] = await readImageFile(file);
        setEditImage(document.getElementById(imgId), replacedImages[key]);
        e.target.value = '';
    });
});

// Front names are printed in capitals, so they are shown in capitals while typing
document.querySelectorAll('#editModal .edit-upper').forEach(input => {
    input.addEventListener('input', () => {
        const pos = input.selectionStart;
        input.value = input.value.toUpperCase();
        input.setSelectionRange(pos, pos);
    });
});

editSaveBtn.addEventListener('click', async () => {
    if (!editingCard) return;
    const value = id => document.getElementById(id).value;
    const changes = {
        lastName: value('edit-lastName'),
        firstName: value('edit-firstName'),
        middleInitial: value('edit-middleInitial'),
        suffix: value('edit-suffix'),
        position: value('edit-position') === 'OTHERS' ? value('edit-position-other').trim() : value('edit-position'),
        staffGroup: editStaffGroup,
        ...replacedImages
    };
    if (!changes.position) {
        document.getElementById('editError').textContent = 'Please specify the position.';
        document.getElementById('edit-position-other').focus();
        return;
    }
    if (editingCard.back) {
        const relationship = value('edit-relationship') === 'OTHERS' ? value('edit-relationship-other').trim() : value('edit-relationship');
        if (value('edit-relationship') === 'OTHERS' && !relationship) {
            document.getElementById('editError').textContent = 'Please specify the relationship.';
            document.getElementById('edit-relationship-other').focus();
            return;
        }
        Object.assign(changes, {
            emergencyName: value('edit-emergencyName'),
            relationship,
            address1: value('edit-address1'),
            address2: value('edit-address2'),
            contact: value('edit-contact')
        });
    }
    const errorBox = document.getElementById('editError');
    errorBox.textContent = '';
    editSaveBtn.disabled = true;
    editSaveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
    try {
        const controlNumber = editingCard.controlNumber;
        const result = await ipcRenderer.invoke('update-card', controlNumber, changes);
        if (!result.success) throw new Error(result.error);
        if (!result.changed.length) {
            errorBox.textContent = 'Nothing was changed.';
            return;
        }
        closeEditModal();
        // The Front/Back tabs may still hold the old version of this card for printing
        ['front', 'back'].forEach(tab => { if (lastGenerated[tab] && lastGenerated[tab].control === controlNumber) lastGenerated[tab] = null; });
        updatePrintButton();
        await openCardPreview(controlNumber, `${changes.firstName} ${changes.middleInitial} ${changes.lastName}`.replace(/\s+/g, ' ').trim());
        const count = result.changed.length;
        showPrintWarning(result.needsReprint
            ? `Card corrected (${count} change${count === 1 ? '' : 's'}). It was already printed: print it again with the reason "Correction", and collect the old card.`
            : `Card corrected (${count} change${count === 1 ? '' : 's'}) - ready to print.`);
        if (activeTab === 'records') loadRecords();
        if (activeTab === 'printlog') loadPrintLog();
    } catch (err) {
        errorBox.textContent = err.message || String(err);
    } finally {
        editSaveBtn.disabled = false;
        editSaveBtn.innerHTML = '<i class="fas fa-save"></i> Save Changes';
    }
});

previewEditBtn.addEventListener('click', openEditModal);
document.getElementById('editCancelBtn').addEventListener('click', closeEditModal);
document.getElementById('editCloseBtn').addEventListener('click', closeEditModal);
editModal.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    // Esc closes an open dropdown first, and only then the editor
    const open = editModal.querySelector('.select-wrapper.open select');
    if (open) open.closeCustom();
    else closeEditModal();
});

function closeCardPreview() {
    previewModal.style.display = 'none';
    resetPreviewPrinting({ front: null, back: null });
    previewControlNumber = '';
    previewFront.innerHTML = '';
    previewBack.innerHTML = '';
}

document.querySelector('#records-table tbody').addEventListener('click', e => {
    const btn = e.target.closest('.view-btn');
    if (btn && !btn.disabled) openCardPreview(btn.dataset.control, btn.dataset.name);
});

document.getElementById('previewCloseBtn').addEventListener('click', closeCardPreview);
previewModal.addEventListener('click', e => {
    if (e.target === previewModal) closeCardPreview();
});
document.addEventListener('keydown', e => {
    // Esc in the reprint question closes only that question, not the preview behind it
    if (e.key === 'Escape' && previewModal.style.display !== 'none' &&
        reprintModal.style.display === 'none' && printConfirmModal.style.display === 'none' &&
        editModal.style.display === 'none') closeCardPreview();
});

previewFolderBtn.addEventListener('click', async () => {
    const result = await ipcRenderer.invoke('open-card-folder', previewControlNumber);
    if (!result.success) {
        status.innerHTML = `<i class="fas fa-exclamation-circle"></i> <span id="status-text">${escapeHtml(result.error)}</span>`;
        status.className = 'status error';
    }
});

// ---------- Send to / receive from another PC ----------

const exportModal = document.getElementById('exportModal');
const importModal = document.getElementById('importModal');
const exportPassword = document.getElementById('exportPassword');
const exportPassword2 = document.getElementById('exportPassword2');
const exportSendBtn = document.getElementById('exportSendBtn');
const importFile = document.getElementById('importFile');
const importPassword = document.getElementById('importPassword');
const importStartBtn = document.getElementById('importStartBtn');
const MIN_TRANSFER_PASSWORD = 8;
const exportSearch = document.getElementById('exportSearch');
const exportList = document.getElementById('exportList');
let exportCards = [];          // every card on this PC, with what happened to it (get_export_candidates)
let exportPicked = new Set();  // control numbers the operator checked; nothing is checked for them

// ---------- shared by the transfer windows: the eye, Caps Lock, and the file box ----------

// The eye shows what was typed: on a remote desktop Caps Lock or the keyboard can differ from your own
document.querySelectorAll('.password-eye').forEach(btn => {
    btn.addEventListener('click', () => {
        const input = document.getElementById(btn.dataset.for);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.innerHTML = `<i class="fas ${show ? 'fa-eye-slash' : 'fa-eye'}"></i>`;
        btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        btn.title = show ? 'Hide password' : 'Show password';
        input.focus();
    });
});

function hidePasswords(container) {
    container.querySelectorAll('.password-eye').forEach(btn => {
        document.getElementById(btn.dataset.for).type = 'password';
        btn.innerHTML = '<i class="fas fa-eye"></i>';
        btn.setAttribute('aria-label', 'Show password');
        btn.title = 'Show password';
    });
    container.querySelectorAll('.caps-warning').forEach(w => { w.hidden = true; });
}

// "Caps Lock is on" under the password, read from each key press (it follows the remote PC's state)
document.querySelectorAll('.caps-warning').forEach(warning => {
    warning.dataset.capsFor.split(' ').forEach(id => {
        const input = document.getElementById(id);
        const check = e => { if (e.getModifierState) warning.hidden = !e.getModifierState('CapsLock'); };
        input.addEventListener('keydown', check);
        input.addEventListener('keyup', check);
        input.addEventListener('mousedown', check);
        // Not hidden on blur: the line would vanish as the mouse goes down on a button below it, the button
        // would jump up, and the click would miss it (found in the v1.7.0 browser check)
    });
});

function fileSizeText(bytes) {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} bytes`;
}

// A file box around a hidden <input type="file">: click (or Enter / Space) to choose, or drag the file onto it.
// onError(message) is called when the dropped file is not an .ossi file.
function makeFileDrop(drop, onError) {
    const input = drop.querySelector('input[type="file"]');
    const empty = drop.querySelector('.file-drop-empty');
    const chosen = drop.querySelector('.file-drop-chosen');
    const show = () => {
        const file = input.files[0];
        if (drop.classList.contains('bad-file')) onError(''); // the refused file's message goes with it
        drop.classList.remove('bad-file');
        drop.classList.toggle('has-file', !!file);
        empty.hidden = !!file;
        chosen.hidden = !file;
        if (file) {
            chosen.querySelector('.file-drop-name').textContent = file.name;
            chosen.querySelector('.file-drop-size').textContent = fileSizeText(file.size);
        }
    };
    drop.addEventListener('click', e => { if (e.target !== input) input.click(); });
    drop.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });
    let depth = 0; // dragenter / dragleave also fire for the box's children
    drop.addEventListener('dragenter', e => { e.preventDefault(); depth++; drop.classList.add('dragover'); });
    drop.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    drop.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.classList.remove('dragover'); } });
    drop.addEventListener('drop', e => {
        e.preventDefault();
        e.stopPropagation();
        depth = 0;
        drop.classList.remove('dragover');
        const files = Array.from(e.dataTransfer.files || []);
        const file = files.find(f => f.name.toLowerCase().endsWith('.ossi'));
        if (!file) {
            drop.classList.add('bad-file');
            onError(files.length ? `"${files[0].name}" is not an .ossi file. Drag the .ossi file here.` : 'Drag a file from File Explorer here.');
            return;
        }
        const list = new DataTransfer();
        list.items.add(file);
        input.files = list.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    input.addEventListener('change', show);
    drop.resetFile = () => { input.value = ''; show(); };
    show();
}

// A file dropped outside a file box must not open in the window (it would replace the app's page)
['dragover', 'drop'].forEach(type => document.addEventListener(type, e => {
    if (!e.target.closest || !e.target.closest('.file-drop')) e.preventDefault();
}));

function transferListHtml(cards, emptyText) {
    if (!cards.length) return `<div class="transfer-empty">${escapeHtml(emptyText)}</div>`;
    return cards.map(c => `<div class="transfer-row">
        <span class="transfer-name">${c.name ? escapeHtml(c.name) : '<span class="cell-empty">—</span>'}</span>
        <span class="control-chip">${escapeHtml(c.controlNumber)}</span>
        ${c.reason ? `<span class="transfer-reason">${escapeHtml(c.reason)}</span>` : ''}
        ${c.hasFront === undefined ? '' : `<span>${c.hasFront ? '<span class="card-chip front">Front</span>' : ''}${c.hasBack ? '<span class="card-chip back">Back</span>' : ''}</span>`}
    </div>`).join('');
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// What already happened to a card, so a second send is a choice made knowingly
function pickStatusHtml(card) {
    const parts = [];
    if (card.timesPrinted) parts.push(`<span class="badge badge-amber">Printed here ${card.timesPrinted}×</span>`);
    if (card.timesSent) {
        parts.push(`<span class="badge badge-amber">Sent ${card.timesSent}× · last ${escapeHtml(formatPrintDate(card.lastSentAt))}</span>`);
    }
    if (card.receivedFrom) parts.push(`<span class="badge badge-blue">Received from ${escapeHtml(card.receivedFrom)}</span>`);
    if (!card.timesPrinted && !card.timesSent) parts.push('<span class="badge badge-muted-soft">Not printed yet</span>');
    return parts.join('');
}

function shownExportCards() {
    const term = exportSearch.value.trim().toLowerCase();
    return exportCards.filter(c => !term || `${c.name} ${c.controlNumber}`.toLowerCase().includes(term));
}

function renderExportList() {
    const shown = shownExportCards();
    if (!exportCards.length) {
        exportList.innerHTML = '<div class="transfer-empty">There are no cards on this PC yet.</div>';
    } else if (!shown.length) {
        exportList.innerHTML = '<div class="transfer-empty">No card matches the search.</div>';
    } else {
        exportList.innerHTML = shown.map(c => {
            const picked = exportPicked.has(c.controlNumber);
            return `<label class="pick-row${picked ? ' picked' : ''}">
                <input type="checkbox" value="${escapeHtml(c.controlNumber)}"${picked ? ' checked' : ''}>
                <span class="transfer-name">${c.name ? escapeHtml(c.name) : '<span class="cell-empty">—</span>'}</span>
                <span class="control-chip">${escapeHtml(c.controlNumber)}</span>
                <span>${c.hasFront ? '<span class="card-chip front">Front</span>' : ''}${c.hasBack ? ' <span class="card-chip back">Back</span>' : ''}</span>
                <span class="pick-status">${pickStatusHtml(c)}</span>
            </label>`;
        }).join('');
    }
    updateExportPicks();
}

function updateExportPicks() {
    const count = exportPicked.size;
    const shown = shownExportCards().length;
    document.getElementById('exportPickCount').textContent = (count ? `${plural(count, 'card')} chosen` : 'No cards chosen') +
        (shown !== exportCards.length ? ` · ${shown} of ${exportCards.length} shown` : ` · ${plural(exportCards.length, 'card')} on this PC`);
    const again = exportCards.filter(c => exportPicked.has(c.controlNumber) && (c.timesPrinted || c.timesSent));
    const note = document.getElementById('exportRepeatNote');
    note.hidden = !again.length;
    note.innerHTML = again.length
        ? `<i class="fas fa-triangle-exclamation"></i> <strong>${again.length === 1 ? '1 chosen card was' : `${again.length} chosen cards were`} printed here or sent before.</strong>
           Send again only if the other PC needs it (for example it could not open the last file): if both PCs print it, there will be two cards.`
        : '';
    exportSendBtn.innerHTML = `<i class="fas fa-lock"></i> Encrypt &amp; Save${count ? ` (${count})` : ''}`;
    validateExportForm();
}

exportList.addEventListener('change', e => {
    if (e.target.type !== 'checkbox') return;
    if (e.target.checked) exportPicked.add(e.target.value); else exportPicked.delete(e.target.value);
    e.target.closest('.pick-row').classList.toggle('picked', e.target.checked);
    updateExportPicks();
});
exportSearch.addEventListener('input', renderExportList);
document.getElementById('exportSelectShown').addEventListener('click', () => {
    shownExportCards().forEach(c => exportPicked.add(c.controlNumber));
    renderExportList();
});
document.getElementById('exportClearPicks').addEventListener('click', () => {
    exportPicked.clear();
    renderExportList();
});

function validateExportForm() {
    const pass = exportPassword.value;
    let error = '';
    if (pass && pass.length < MIN_TRANSFER_PASSWORD) error = `The password needs at least ${MIN_TRANSFER_PASSWORD} characters.`;
    else if (pass && pass !== pass.trim()) error = 'The password cannot start or end with a space.';
    else if (exportPassword2.value && pass !== exportPassword2.value) error = 'The two passwords do not match.';
    document.getElementById('exportError').textContent = error;
    exportSendBtn.disabled = !exportPicked.size || !!error || !pass || pass !== exportPassword2.value;
}

async function openExportModal() {
    document.getElementById('exportForm').hidden = false;
    document.getElementById('exportResult').hidden = true;
    exportPassword.value = '';
    exportPassword2.value = '';
    exportSearch.value = '';
    exportPicked = new Set();
    hidePasswords(exportModal);
    document.getElementById('exportError').textContent = '';
    exportList.innerHTML = '<div class="transfer-empty"><i class="fas fa-spinner fa-spin"></i> Loading...</div>';
    exportModal.style.display = 'flex';
    try {
        const result = await ipcRenderer.invoke('get-export-candidates');
        if (!result.success) throw new Error(result.error);
        exportCards = result.cards;
        renderExportList();
    } catch (err) {
        exportCards = [];
        exportList.innerHTML = `<div class="transfer-empty">${escapeHtml(err.message || err)}</div>`;
        updateExportPicks();
    }
    exportSearch.focus();
}

exportPassword.addEventListener('input', validateExportForm);
exportPassword2.addEventListener('input', validateExportForm);

exportSendBtn.addEventListener('click', async () => {
    exportSendBtn.disabled = true;
    exportSendBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Encrypting...';
    try {
        // In the order shown, so the file and the history list them as the operator saw them
        const chosen = exportCards.map(c => c.controlNumber).filter(n => exportPicked.has(n));
        const result = await ipcRenderer.invoke('export-for-printing', exportPassword.value, chosen);
        if (!result.success) throw new Error(result.error);
        const sent = result.sent.length;
        document.getElementById('exportResultText').textContent =
            `${plural(sent, 'card')} saved for the other PC and marked "Sent to other PC" here.`;
        document.getElementById('exportResultPath').textContent = result.path;
        document.getElementById('exportResultList').innerHTML = transferListHtml(result.sent, '') +
            (result.skipped.length ? `<div class="transfer-list-title">Not sent:</div>` + transferListHtml(result.skipped, '') : '');
        document.getElementById('exportForm').hidden = true;
        document.getElementById('exportResult').hidden = false;
        exportPassword.value = '';
        exportPassword2.value = '';
        hidePasswords(exportModal);
        if (activeTab === 'records') loadRecords();
        updateExportPicks();
        return;
    } catch (err) {
        document.getElementById('exportError').textContent = err.message || String(err);
    }
    updateExportPicks();
});

document.getElementById('exportOpenFolderBtn').addEventListener('click', () => ipcRenderer.invoke('open-exports-folder'));
document.getElementById('exportAgainBtn').addEventListener('click', openExportModal);

const importDrop = importFile.closest('.file-drop');
makeFileDrop(importDrop, message => { document.getElementById('importError').textContent = message; });

function validateImportForm() {
    importStartBtn.disabled = !importFile.files.length || !importPassword.value;
}

function openImportModal() {
    document.getElementById('importForm').hidden = false;
    document.getElementById('importResult').hidden = true;
    importDrop.resetFile();
    importPassword.value = '';
    hidePasswords(importModal);
    document.getElementById('importError').textContent = '';
    validateImportForm();
    importModal.style.display = 'flex';
    importDrop.focus();
}

importFile.addEventListener('change', validateImportForm);
importPassword.addEventListener('input', validateImportForm);
importPassword.addEventListener('keydown', e => { if (e.key === 'Enter' && !importStartBtn.disabled) importStartBtn.click(); });

function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = () => reject(new Error('The file could not be read'));
        reader.readAsDataURL(file);
    });
}

importStartBtn.addEventListener('click', async () => {
    importStartBtn.disabled = true;
    importStartBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Decrypting...';
    document.getElementById('importError').textContent = '';
    try {
        const file = importFile.files[0];
        const data = await readFileAsBase64(file);
        const result = await ipcRenderer.invoke('import-print-transfer', data, importPassword.value, file.name);
        if (!result.success) throw new Error(result.error);
        const added = result.imported.length;
        document.getElementById('importResultText').textContent =
            `${added} card${added === 1 ? '' : 's'} added from ${result.sourcePc}${result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.`;
        document.getElementById('importResultList').innerHTML = transferListHtml(result.imported, 'No new cards in this file.') +
            (result.skipped.length ? `<div class="transfer-list-title">Skipped (nothing was changed):</div>` + transferListHtml(result.skipped, '') : '');
        document.getElementById('importForm').hidden = true;
        document.getElementById('importResult').hidden = false;
        importPassword.value = '';
        hidePasswords(importModal);
        if (activeTab === 'records') loadRecords();
    } catch (err) {
        document.getElementById('importError').textContent = err.message || String(err);
    }
    importStartBtn.innerHTML = '<i class="fas fa-unlock"></i> Decrypt &amp; Add';
    validateImportForm();
});

function closeTransferModals() {
    exportModal.style.display = 'none';
    importModal.style.display = 'none';
    exportPassword.value = '';
    exportPassword2.value = '';
    importPassword.value = '';
    hidePasswords(exportModal);
    hidePasswords(importModal);
}

// ---------- Send & receive history (transfer_log): every file sent, received or not opened ----------

const historyModal = document.getElementById('historyModal');
const historyList = document.getElementById('historyList');
const historySearch = document.getElementById('historySearch');
let historyEntries = [];

function historyEntryHtml(entry, index) {
    const cards = entry.cards || [];
    const file = entry.fileName ? escapeHtml(entry.fileName) : 'file name not recorded';
    const id = entry.batchId ? ` · send no. ${escapeHtml(entry.batchId)}` : '';
    let icon, title, note = entry.note || '';
    if (entry.direction === 'out') {
        icon = 'fa-file-export';
        title = `Sent ${plural(entry.cardCount, 'card')}`;
        if (entry.skippedCount) note = [note, `${entry.skippedCount} not sent`].filter(Boolean).join(' · ');
    } else if (entry.direction === 'in') {
        icon = 'fa-file-import';
        title = `Received from ${escapeHtml(entry.otherPc || 'another PC')}: ${entry.addedCount} added` +
            (entry.skippedCount ? `, ${entry.skippedCount} skipped (already here)` : '');
    } else {
        icon = 'fa-circle-exclamation';
        title = 'Could not open a file';
    }
    return `<div class="history-entry${entry.direction === 'in_failed' ? ' failed' : ''}">
        <button type="button" class="history-head" data-index="${index}" aria-expanded="false">
            <i class="fas ${icon}"></i>
            <span class="history-main">
                <span class="history-title">${title}</span>
                <span class="history-sub">${file}${id}</span>
                ${note ? `<span class="history-note">${escapeHtml(note)}</span>` : ''}
            </span>
            <span class="history-when">${escapeHtml(formatPrintDate(entry.happenedAt))}</span>
        </button>
        <div class="history-cards" hidden>${cards.length ? transferListHtml(cards, '') : '<div class="transfer-empty">No cards were added from this file.</div>'}</div>
    </div>`;
}

function renderHistory() {
    const term = historySearch.value.trim().toLowerCase();
    const rows = historyEntries
        .map((entry, index) => [entry, index])
        .filter(([e]) => !term || [e.fileName, e.otherPc, e.note, e.batchId, ...(e.cards || []).flatMap(c => [c.name, c.controlNumber])]
            .some(v => String(v || '').toLowerCase().includes(term)));
    historyList.innerHTML = rows.length
        ? rows.map(([entry, index]) => historyEntryHtml(entry, index)).join('')
        : `<div class="transfer-empty">${historyEntries.length ? 'Nothing matches the search.' : 'Nothing sent or received on this PC yet.'}</div>`;
}

historyList.addEventListener('click', e => {
    const head = e.target.closest('.history-head');
    if (!head) return;
    const cards = head.nextElementSibling;
    cards.hidden = !cards.hidden;
    head.setAttribute('aria-expanded', String(!cards.hidden));
});
historySearch.addEventListener('input', renderHistory);

async function openHistoryModal() {
    historySearch.value = '';
    historyList.innerHTML = '<div class="transfer-empty"><i class="fas fa-spinner fa-spin"></i> Loading...</div>';
    historyModal.style.display = 'flex';
    try {
        const result = await ipcRenderer.invoke('get-transfer-history');
        if (!result.success) throw new Error(result.error);
        historyEntries = result.entries || [];
        renderHistory();
    } catch (err) {
        historyList.innerHTML = `<div class="transfer-empty">${escapeHtml(err.message || err)}</div>`;
    }
    historySearch.focus();
}

function closeHistoryModal() {
    historyModal.style.display = 'none';
}

document.querySelectorAll('[data-history]').forEach(btn => btn.addEventListener('click', openHistoryModal));
document.getElementById('historyCloseBtn').addEventListener('click', closeHistoryModal);
historyModal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeHistoryModal(); } });

document.getElementById('sendToPcBtn').addEventListener('click', openExportModal);
document.getElementById('receiveFromPcBtn').addEventListener('click', openImportModal);
['exportCancelBtn', 'exportDoneBtn', 'importCancelBtn', 'importDoneBtn'].forEach(id =>
    document.getElementById(id).addEventListener('click', closeTransferModals));
[exportModal, importModal].forEach(modal => modal.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeTransferModals();
}));

// ---------- Import from website: fill the form from the employee record's ID card file ----------
// HR makes the file on the OSSI Workforce System (employee record → ID card → Prepare ID card file). It fills
// both tabs and both pictures; nothing is saved until the card is downloaded, as when typing by hand.
const websiteModal = document.getElementById('websiteModal');
const websiteFile = document.getElementById('websiteFile');
const websitePassword = document.getElementById('websitePassword');
const websiteStartBtn = document.getElementById('websiteStartBtn');
const websiteError = document.getElementById('websiteError');

function validateWebsiteForm() {
    websiteStartBtn.disabled = !websiteFile.files.length || !websitePassword.value;
}

const websiteDrop = websiteFile.closest('.file-drop');
makeFileDrop(websiteDrop, message => { websiteError.textContent = message; });

function openWebsiteModal() {
    websiteDrop.resetFile();
    websitePassword.value = '';
    hidePasswords(websiteModal);
    websiteError.textContent = '';
    validateWebsiteForm();
    websiteModal.style.display = 'flex';
    websiteDrop.focus();
}

function closeWebsiteModal() {
    websiteModal.style.display = 'none';
    websitePassword.value = '';
    hidePasswords(websiteModal);
}

// Shows or hides the "Please specify relationship" box, with its text
function showRelationshipOther(shown, text) {
    backRelationshipOtherInput.style.display = shown ? 'block' : 'none';
    backRelationshipOtherInput.value = shown ? text : '';
}

// The relationship on the Back ID form: one of the list, or Others with its own words (e.g. Stepmother)
function setRelationship(value) {
    const listed = !value || Array.from(backRelationshipInput.options).some(o => o.value === value && o.value !== 'OTHERS');
    setCustomSelect(backRelationshipInput, listed ? value : 'OTHERS');
    showRelationshipOther(!listed, listed ? '' : value);
}

// A custom dropdown: the hidden <select>, the shown text, and which option looks chosen
function setCustomSelect(select, value) {
    const known = Array.from(select.options).some(option => option.value === value);
    select.value = known ? value : '';
    const wrapper = select.closest('.select-wrapper');
    if (!wrapper) return;
    wrapper.querySelector('.select-text').textContent = select.options[select.selectedIndex].textContent.trim();
    wrapper.querySelector('.select-trigger').classList.toggle('is-placeholder', select.value === '');
    wrapper.querySelectorAll('.option').forEach(option => option.classList.toggle('selected', option.dataset.value === select.value));
}

function showPicture(img, placeholder, dataUrl) {
    img.src = dataUrl;
    img.style.display = 'block';
    updatePlaceholder(placeholder, true);
}

function fillFromWebsite(card) {
    // Start from a clean form, exactly as New ID does
    document.getElementById('newIdBtn').click();
    const { front, back } = card;

    lastNameInput.value = front.lastName;
    firstNameInput.value = front.firstName;
    middleInitialInput.value = front.middleInitial;
    // The website sends "JR."; the front's options are " JR.", the back's " Jr."
    setCustomSelect(suffixInput, front.suffix ? ' ' + front.suffix : '');
    setCustomSelect(positionInput, front.position || 'SECURITY GUARD');
    if (positionInput.value === 'OTHERS') {
        positionOtherInput.style.display = 'block';
        positionOtherInput.value = front.positionOther;
    }
    // The website sends an office job as Others: Office staff (HR can switch it before downloading)
    setStaffGroup(groupForPosition(positionInput.value));
    idNumberInput.value = front.idNumber;
    idNumberInput.dispatchEvent(new Event('input', { bubbles: true }));

    backFirstNameInput.value = back.firstName;
    backMiddleInitialInput.value = back.middleInitial;
    backSurnameInput.value = back.surname;
    const backSuffix = { 'JR.': ' Jr.', 'SR.': ' Sr.' }[back.suffix] ?? (back.suffix ? ' ' + back.suffix : '');
    setCustomSelect(backSuffixInput, backSuffix);
    setRelationship(back.relationship);
    if (back.contact) {
        const type = isValidMobileInput(back.contact) ? 'mobile' : 'landline';
        setPhoneType(type);
        backContactInput.value = PHONE_TYPES[type].format(back.contact);
    }
    backAddress1Input.value = back.address1;
    backAddress2Input.value = back.address2;

    const missing = [];
    if (card.idPicture) {
        idPicBase64 = card.idPicture;
        showPicture(preview, idPlaceholder, idPicBase64);
    } else {
        missing.push('ID photo');
    }
    if (card.signaturePicture) {
        sigBase64 = card.signaturePicture;
        showPicture(sigPreview, sigPlaceholder, sigBase64);
    } else {
        missing.push('signature');
    }

    checkReady();
    const name = [front.firstName, front.lastName].filter(Boolean).join(' ');
    const gap = missing.length ? ` The file has no ${missing.join(' or ')}: add it before downloading.` : '';
    status.innerHTML = `<i class="fas ${missing.length ? 'fa-exclamation-circle' : 'fa-check-circle'}"></i> <span id="status-text">${escapeHtml(`Filled from the website: ${name} (${front.idNumber}). Check the Front ID and Back ID, then press Update Data.${gap}`)}</span>`;
    status.className = missing.length ? 'status error' : 'status success';
}

websiteFile.addEventListener('change', validateWebsiteForm);
websitePassword.addEventListener('input', validateWebsiteForm);
websitePassword.addEventListener('keydown', e => { if (e.key === 'Enter' && !websiteStartBtn.disabled) websiteStartBtn.click(); });

websiteStartBtn.addEventListener('click', async () => {
    websiteStartBtn.disabled = true;
    websiteStartBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Opening...';
    websiteError.textContent = '';
    try {
        const data = await readFileAsBase64(websiteFile.files[0]);
        const result = await ipcRenderer.invoke('read-website-card', data, websitePassword.value);
        if (!result.success) throw new Error(result.error);
        closeWebsiteModal();
        fillFromWebsite(result.card);
    } catch (err) {
        websiteError.textContent = err.message || String(err);
    }
    websiteStartBtn.innerHTML = '<i class="fas fa-unlock"></i> Open &amp; Fill';
    validateWebsiteForm();
});

document.getElementById('importWebsiteBtn').addEventListener('click', openWebsiteModal);
document.getElementById('websiteCancelBtn').addEventListener('click', closeWebsiteModal);
websiteModal.addEventListener('keydown', e => { if (e.key === 'Escape') closeWebsiteModal(); });

// ---------- Print Log tab: every card side sent to the printer ----------

const logTableBody = document.querySelector('#log-table tbody');
const logSearchInput = document.getElementById('log-search');
const logReprintsOnly = document.getElementById('logReprintsOnly');
const logRangeButtons = document.querySelectorAll('.log-range [data-range]');
let printLogEntries = [];
let logRange = 'month';

function inLogRange(entry) {
    const printed = new Date(entry.printedAt);
    const now = new Date();
    switch (logRange) {
        case 'today': return printed.toDateString() === now.toDateString();
        case 'week': return now - printed <= 7 * 24 * 60 * 60 * 1000;
        case 'month': return printed.getFullYear() === now.getFullYear() && printed.getMonth() === now.getMonth();
        default: return true;
    }
}

// Tiles count the whole period; the search box and "Only reprints" only narrow the table
function renderPrintLogStats(entries) {
    const reprints = entries.filter(e => e.isReprint);
    document.getElementById('logStatReprints').textContent = reprints.length;
    document.getElementById('logStatCards').textContent =
        new Set(entries.filter(e => e.side !== 'transfer').map(e => e.controlNumber)).size;

    // Most common reasons, e.g. "Lost 3 · Damaged 1" ("Lost: left in jeepney" counts as Lost)
    const reasons = {};
    reprints.forEach(e => {
        const reason = (e.reason || 'No reason').split(':')[0].trim();
        reasons[reason] = (reasons[reason] || 0) + 1;
    });
    const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `${r} ${n}`).join(' · ');
    document.getElementById('logStatReasons').textContent = top || 'none in this period';
}

function renderPrintLog() {
    const inPeriod = printLogEntries.filter(inLogRange);
    renderPrintLogStats(inPeriod);

    const term = logSearchInput.value.trim().toLowerCase();
    const rows = inPeriod.filter(e =>
        (!logReprintsOnly.checked || e.isReprint) &&
        (!term || [e.name, e.controlNumber, e.reason, e.printer, e.otherPc].some(v => String(v || '').toLowerCase().includes(term)))
    );

    const table = document.getElementById('log-table');
    const empty = document.getElementById('log-empty');
    if (!rows.length) {
        table.hidden = true;
        empty.hidden = false;
        document.getElementById('log-empty-title').textContent = printLogEntries.length ? 'No prints match' : 'Nothing printed yet';
        document.getElementById('log-empty-text').textContent = printLogEntries.length
            ? 'Try another period, turn off "Only reprints", or clear the search.'
            : 'Cards appear here when they are sent to the printer.';
        logTableBody.innerHTML = '';
        return;
    }
    table.hidden = false;
    empty.hidden = true;

    const dash = '<span class="cell-empty">—</span>';
    logTableBody.innerHTML = rows.map(e => {
        const printed = new Date(e.printedAt);
        const transfer = e.side === 'transfer';
        const type = transfer
            ? (e.direction === 'out'
                ? '<span class="badge badge-transfer"><i class="fas fa-file-export"></i> Sent to other PC</span>'
                : `<span class="badge badge-transfer"><i class="fas fa-file-import"></i> Received${e.otherPc ? ` from ${escapeHtml(e.otherPc)}` : ''}</span>`)
            : e.isReprint ? '<span class="badge badge-rehire">Reprint</span>' : '<span class="badge badge-muted">First print</span>';
        return `<tr class="${e.isReprint ? 'log-reprint' : transfer ? 'log-transfer' : ''}">
            <td>${escapeHtml(printed.toLocaleDateString())}<span class="cell-sub">${escapeHtml(printed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</span></td>
            <td class="cell-name">${e.name ? escapeHtml(e.name) : dash}</td>
            <td><span class="control-chip">${escapeHtml(e.controlNumber)}</span></td>
            <td>${transfer ? dash : `<span class="card-chip ${e.side === 'back' ? 'back' : 'front'}">${e.side === 'back' ? 'Back' : 'Front'}</span>`}</td>
            <td>${type}</td>
            <td class="log-reason">${e.reason ? escapeHtml(e.reason) : dash}</td>
            <td>${e.printer ? escapeHtml(e.printer) : dash}</td>
            <td class="cell-actions"><button class="view-btn" data-control="${escapeHtml(e.controlNumber)}" data-name="${escapeHtml(e.name)}"><i class="fas fa-eye"></i> View</button></td>
        </tr>`;
    }).join('');
}

async function loadPrintLog() {
    try {
        const result = await ipcRenderer.invoke('get-print-log');
        if (!result.success) throw new Error(result.error);
        printLogEntries = result.entries || [];
    } catch (err) {
        console.error('Failed to load the print log:', err);
        printLogEntries = [];
    }
    renderPrintLog();
}

logRangeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        logRange = btn.dataset.range;
        logRangeButtons.forEach(b => {
            b.classList.toggle('active', b === btn);
            b.setAttribute('aria-checked', String(b === btn));
        });
        renderPrintLog();
    });
});
logReprintsOnly.addEventListener('change', renderPrintLog);
logSearchInput.addEventListener('input', renderPrintLog);

logTableBody.addEventListener('click', e => {
    const btn = e.target.closest('.view-btn');
    if (btn) openCardPreview(btn.dataset.control, btn.dataset.name);
});

function showRecordsEmpty(title, text) {
    document.getElementById('records-table').hidden = true;
    document.getElementById('records-empty-title').textContent = title;
    document.getElementById('records-empty-text').textContent = text;
    document.getElementById('records-empty').hidden = false;
}

function hideRecordsEmpty() {
    document.getElementById('records-table').hidden = false;
    document.getElementById('records-empty').hidden = true;
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function updateSortIndicators() {
    const headers = document.querySelectorAll('#records-table th[data-sort]');
    headers.forEach(th => {
        th.classList.remove('sort-asc', 'sort-desc');
        if (th.dataset.sort === recordsSortColumn) {
            th.classList.add(recordsSortDirection === 'asc' ? 'sort-asc' : 'sort-desc');
        }
    });
}

// Initialize button state on load
checkReady();

// Initialize auto-capitalize on load
setupAutoCapitalize();

// Initialize back panel name formatting
setupBackNameFormatting();