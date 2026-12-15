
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
    