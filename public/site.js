document.querySelectorAll("#yr").forEach(element => {
  element.textContent = String(new Date().getFullYear());
});

const menuButton = document.getElementById("navToggle");
const navLinks = document.getElementById("navLinks");
menuButton?.addEventListener("click", () => {
  const isOpen = navLinks?.classList.toggle("open") || false;
  menuButton.setAttribute("aria-expanded", String(isOpen));
});
