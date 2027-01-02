
document.addEventListener("DOMContentLoaded", function () {

    fetch("./navbar.html")
        .then(response => {
            if (!response.ok) {
                throw new Error("Navbar could not be loaded");
            }
            return response.text();
        })
        .then(data => {
            document.getElementById("navbar-container").innerHTML = data;
        })
        .catch(error => {
            console.error("Error loading navbar:", error);
        });

});



        document.addEventListener("DOMContentLoaded", function () {
            const toggleBtn = document.getElementById("toggleSidebarBtn");
            const navContainer = document.getElementById("navbar-container");

            function prepareNavLabels() {
                document.querySelectorAll(".navbar li a").forEach(function (link) {
                    if (!link.title) {
                        link.title = link.textContent.trim();
                    }
                    if (!link.querySelector(".nav-label")) {
                        Array.from(link.childNodes).forEach(function (node) {
                            if (node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== "") {
                                const span = document.createElement("span");
                                span.className = "nav-label";
                                span.textContent = node.textContent.trim();
                                link.replaceChild(span, node);
                            }
                        });
                    }
                });
            }

            prepareNavLabels();

            if (navContainer) {
                const observer = new MutationObserver(prepareNavLabels);
                observer.observe(navContainer, { childList: true, subtree: true });
            }

            if (toggleBtn) {
                toggleBtn.addEventListener("click", function () {
                    prepareNavLabels();
                    document.body.classList.toggle("sidebar-hidden");
                    const isHidden = document.body.classList.contains("sidebar-hidden");

                    toggleBtn.innerHTML = isHidden ? "&#9776;" : "&#9664;";
                    toggleBtn.title = isHidden ? "Show Sidebar" : "Hide Sidebar";
                });
            }
        });
    

        /* =========================
   GLOBAL SIDEBAR IN / OUT TOGGLE
========================= */
(function () {
    function prepareNavLabels() {
        document.querySelectorAll(".navbar li a").forEach(function (link) {
            if (!link.title) {
                link.title = link.textContent.trim();
            }
            if (!link.querySelector(".nav-label")) {
                Array.from(link.childNodes).forEach(function (node) {
                    if (node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== "") {
                        const span = document.createElement("span");
                        span.className = "nav-label";
                        span.textContent = node.textContent.trim();
                        link.replaceChild(span, node);
                    }
                });
            }
        });
    }

    function setSidebarHidden(isHidden) {
        prepareNavLabels();
        document.body.classList.toggle("sidebar-hidden", isHidden);

        const toggleBtn = document.getElementById("toggleSidebarBtn");
        if (toggleBtn) {
            toggleBtn.innerHTML = isHidden ? "&#9776;" : "&#9664;";
            toggleBtn.title = isHidden ? "Show Sidebar" : "Hide Sidebar";
        }
    }

    // Run in capture phase on document so page-level button blockers cannot intercept it
    document.addEventListener("click", function (e) {
        const toggleBtn = e.target.closest("#toggleSidebarBtn, .sidebar-emoji-btn");
        if (toggleBtn) {
            e.preventDefault();
            e.stopImmediatePropagation();
            const isCurrentlyHidden = document.body.classList.contains("sidebar-hidden");
            setSidebarHidden(!isCurrentlyHidden);
            return;
        }

        const brandTitle = e.target.closest(".header h1");
        if (brandTitle) {
            setSidebarHidden(false);
        }
    }, true);

    document.addEventListener("DOMContentLoaded", function () {
        prepareNavLabels();

        if (window.innerWidth <= 768) {
            setSidebarHidden(true);
        }

        const navContainer = document.getElementById("navbar-container");
        if (navContainer) {
            const observer = new MutationObserver(prepareNavLabels);
            observer.observe(navContainer, { childList: true, subtree: true });
        }
    });
})();

/* =========================
   HEADER PROFILE & LOGOUT (ALL PAGES)
========================= */
document.addEventListener("DOMContentLoaded", function () {
    const header = document.querySelector(".header");
    if (!header) return;

    function handleLogout() {
        const keysToClear = [
            "loggedInUser",
            "loggedInEmployeeEmail",
            "loggedInUsername",
            "loggedInRole",
            "userRole",
            "role",
            "isGrantLeave",
            "username"
        ];
        keysToClear.forEach((key) => localStorage.removeItem(key));
        sessionStorage.clear();
        window.location.href = "./login4.html";
    }

    // Leave pages that already define .header-user (e.g., attendance.html) intact
    const existingHeaderUser = header.querySelector(".header-user");
    if (existingHeaderUser) {
        const storedUser = (localStorage.getItem("loggedInUser") || "").trim();
        const nameEl = existingHeaderUser.querySelector("#displayUserName, #headerUserName");
        if (storedUser && nameEl) {
            nameEl.textContent = storedUser;
        }
        return;
    }

    const existingName =
        document.getElementById("displayUserName") ||
        document.getElementById("headerUserName");

    const fallbackText = existingName ? existingName.textContent.trim() : "User";
    const storedUser = (localStorage.getItem("loggedInUser") || "").trim();
    const displayName = storedUser || fallbackText || "User";

    const headerUser = document.createElement("div");
    headerUser.className = "header-user";

    const profileDiv = document.createElement("div");
    profileDiv.className = "user-profile";

    const profileIcon = document.createElement("i");
    profileIcon.className = "fa-solid fa-circle-user";
    profileIcon.setAttribute("aria-hidden", "true");

    const nameSpan = document.createElement("span");
    nameSpan.id = existingName ? existingName.id : "displayUserName";
    nameSpan.textContent = displayName;

    profileDiv.append(profileIcon, nameSpan);

    const logoutBtn = document.createElement("button");
    logoutBtn.type = "button";
    logoutBtn.id = "logoutBtn";
    logoutBtn.className = "logout-btn";

    const logoutIcon = document.createElement("i");
    logoutIcon.className = "fa-solid fa-right-from-bracket";
    logoutIcon.setAttribute("aria-hidden", "true");

    logoutBtn.append(logoutIcon, document.createTextNode(" Logout"));
    logoutBtn.addEventListener("click", handleLogout);

    headerUser.append(profileDiv, logoutBtn);

    if (existingName && existingName.parentElement === header) {
        header.replaceChild(headerUser, existingName);
    } else {
        header.appendChild(headerUser);
    }
});