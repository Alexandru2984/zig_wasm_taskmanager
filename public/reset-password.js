'use strict';

// Capture the credential once and remove it from the visible URL. New emails
// use fragments (never sent in an HTTP request); old query links still work.
const resetToken = (() => {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const token = fragment.get('token') || url.searchParams.get('token') || '';
    if (fragment.has('token') || url.searchParams.has('token')) {
        fragment.delete('token');
        url.searchParams.delete('token');
        url.hash = fragment.toString();
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
    return /^[a-f0-9]{64}$/i.test(token) ? token : null;
})();

(function initTheme() {
    try {
        const saved = localStorage.getItem('theme');
        if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved);
    } catch (_) { /* private mode */ }
})();

let resetPending = false;
async function handleResetPassword(e) {
    e.preventDefault();
    if (resetPending) return;
    const form = e.currentTarget;
    const newPassword = document.getElementById('newPassword').value;
    const confirmPassword = document.getElementById('confirmPassword').value;
    const errorEl = document.getElementById('resetError');
    const successEl = document.getElementById('resetSuccess');
    const submitBtn = form.querySelector('button[type="submit"]');
    errorEl.textContent = '';
    successEl.classList.add('hidden');

    if (!resetToken) {
        errorEl.textContent = 'This reset link is invalid. Request a new link from the login screen.';
        return;
    }
    if (newPassword !== confirmPassword) {
        errorEl.textContent = 'Passwords do not match.';
        return;
    }

    resetPending = true;
    form.setAttribute('aria-busy', 'true');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Resetting…';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let completed = false;
    try {
        const response = await fetch('/api/auth/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: resetToken, new_password: newPassword }),
            signal: controller.signal,
        });
        const data = await response.json();
        if (response.ok) {
            completed = true;
            form.reset();
            successEl.classList.remove('hidden');
            submitBtn.textContent = 'Password reset';
            setTimeout(() => { window.location.href = '/'; }, 2000);
        } else errorEl.textContent = data.error || 'Could not reset the password. Request a new reset link.';
    } catch (_) {
        errorEl.textContent = 'Could not confirm the reset. Try signing in, or request a new reset link.';
    } finally {
        clearTimeout(timeout);
        form.removeAttribute('aria-busy');
        // A successful single-use token must not be sent again while redirecting.
        if (!completed) {
            resetPending = false;
            submitBtn.disabled = false;
            submitBtn.textContent = 'Reset password';
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('resetForm')?.addEventListener('submit', handleResetPassword);
});
