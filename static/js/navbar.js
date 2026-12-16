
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