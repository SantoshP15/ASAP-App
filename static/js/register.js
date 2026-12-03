document.addEventListener('DOMContentLoaded', function() {
    const registerForm = document.getElementById('registerForm');
    const registerBtn = document.getElementById('registerBtn');
    const registerError = document.getElementById('registerError');
    const employeeId = new URLSearchParams(window.location.search).get('employeeId');

    registerForm.addEventListener('submit', async function(e) {
        e.preventDefault();
        const username = document.getElementById('username').value.trim();
        const email = document.getElementById('email').value.trim();
        const password = document.getElementById('password').value;
        const confirmPassword = document.getElementById('confirmPassword').value;

        registerError.textContent = '';
        if (password !== confirmPassword) {
            registerError.textContent = 'Passwords do not match.';
            return;
        }

        registerBtn.disabled = true;
        try {
            const response = await fetch('http://localhost:3000/api/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, email, password, employeeId })
            });
            const data = await response.json();

            if (!response.ok) {
                registerError.textContent = data.error || 'Registration failed. Please try again.';
                return;
            }

            registerForm.reset();
            registerError.textContent = employeeId
                ? 'Credentials created and linked to the employee. You can now sign in.'
                : 'Registration successful. You can now sign in.';
        } catch (error) {
            console.error('Registration request failed:', error);
            registerError.textContent = 'Unable to connect to the server. Please try again.';
        } finally {
            registerBtn.disabled = false;
        }
    });
});
