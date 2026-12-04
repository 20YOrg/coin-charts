export function openMAModal(chart) {
    const modal = document.getElementById('ma-modal');
    const overlay = document.getElementById('modal-overlay');
    const inputs = [
        { enabled: 'ma1-enabled', period: 'ma1-period', color: 'ma1-color' },
        { enabled: 'ma2-enabled', period: 'ma2-period', color: 'ma2-color' },
        { enabled: 'ma3-enabled', period: 'ma3-period', color: 'ma3-color' },
    ];

    inputs.forEach((input, index) => {
        document.getElementById(input.enabled).checked = chart.movingAverages[index].enabled;
        document.getElementById(input.period).value = chart.movingAverages[index].period;
        document.getElementById(input.color).value = chart.movingAverages[index].color;
    });

    // Set default periods in modal inputs
    document.getElementById('ma1-period').value = chart.movingAverages[0].period || 7;
    document.getElementById('ma2-period').value = chart.movingAverages[1].period || 30;
    document.getElementById('ma3-period').value = chart.movingAverages[2].period || 365;

    document.getElementById('bb-enabled').checked = chart.bollinger.enabled;
    document.getElementById('bb-period').value = chart.bollinger.period;
    document.getElementById('bb-mult').value = chart.bollinger.mult;
    document.getElementById('bb-color').value = chart.bollinger.color;

    renderIndicatorToggles(chart);

    modal.style.display = 'block';
    overlay.style.display = 'block';
    window.currentChart = chart;

    const cancelBtn = document.querySelector('.cancel-btn');
    const saveBtn = document.querySelector('.save-btn');

    const cancelClone = cancelBtn.cloneNode(true);
    const saveClone = saveBtn.cloneNode(true);
    cancelBtn.parentNode.replaceChild(cancelClone, cancelBtn);
    saveBtn.parentNode.replaceChild(saveClone, saveBtn);

    cancelClone.addEventListener('click', closeMAModal);
    saveClone.addEventListener('click', () => saveMAModal(chart));
}

export function closeMAModal() {
    const modal = document.getElementById('ma-modal');
    const overlay = document.getElementById('modal-overlay');
    modal.style.display = 'none';
    overlay.style.display = 'none';
    document.getElementById('tool-ma')?.classList.remove('active');
}

export function saveMAModal(chart) {
    const inputs = [
        { enabled: 'ma1-enabled', period: 'ma1-period', color: 'ma1-color' },
        { enabled: 'ma2-enabled', period: 'ma2-period', color: 'ma2-color' },
        { enabled: 'ma3-enabled', period: 'ma3-period', color: 'ma3-color' },
    ];

    chart.movingAverages = inputs.map(input => {
        const period = parseInt(document.getElementById(input.period).value, 10);
        return {
            enabled: document.getElementById(input.enabled).checked,
            period: isNaN(period) || period < 1 ? 7 : period, // Default to 7 if invalid
            color: document.getElementById(input.color).value,
        };
    });

    const bbPeriod = parseInt(document.getElementById('bb-period').value, 10);
    const bbMult = parseFloat(document.getElementById('bb-mult').value);
    chart.bollinger = {
        enabled: document.getElementById('bb-enabled').checked,
        period: isNaN(bbPeriod) || bbPeriod < 2 ? 20 : bbPeriod,
        mult: !Number.isFinite(bbMult) || bbMult <= 0 ? 2 : bbMult,
        color: document.getElementById('bb-color').value,
    };

    (chart.indicatorToggles || []).forEach(toggle => {
        const box = document.getElementById(toggleInputId(toggle));
        if (!box) return;
        const enabled = box.checked;
        if (enabled !== !!toggle.enabled) {
            toggle.enabled = enabled;
            toggle.onChange?.(enabled);
        }
    });

    closeMAModal();
    chart.render();
}

const toggleInputId = toggle => `indicator-toggle-${toggle.id}`;

// The host's own overlays (chart.addIndicatorToggle), one row each under the
// built-in ones: a checkbox and a name, applied on Save like the rest.
function renderIndicatorToggles(chart) {
    const list = document.querySelector('#ma-modal .ma-list');
    if (!list) return;
    list.querySelectorAll('.ma-config-toggle').forEach(row => row.remove());
    (chart.indicatorToggles || []).forEach(toggle => {
        const row = document.createElement('div');
        row.className = 'ma-config ma-config-toggle';
        const label = document.createElement('label');
        label.className = 'ma-enabled';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.id = toggleInputId(toggle);
        box.checked = !!toggle.enabled;
        label.append(box, document.createElement('span'));
        const name = document.createElement('label');
        name.className = 'ma-name';
        name.htmlFor = box.id;
        name.textContent = toggle.label;
        row.append(label, name);
        if (toggle.description) {
            const note = document.createElement('div');
            note.className = 'ma-toggle-note';
            note.textContent = toggle.description;
            row.append(note);
        }
        list.append(row);
    });
}