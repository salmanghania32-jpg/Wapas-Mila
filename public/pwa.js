let installPrompt = null;

function showInstallButtons() {
  document.querySelectorAll("[data-install-app]").forEach(button => {
    button.hidden = false;
  });
}

showInstallButtons();
document.querySelectorAll("[data-install-app]").forEach(button => {
  button.addEventListener("click", installApp);
});

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  showInstallButtons();
});

export async function installApp() {
  if (!installPrompt) {
    alert("App install option browser ke menu se available hoti hai:\nAndroid: Menu > Add to Home screen\nDesktop: Address bar ka Install icon");
    return;
  }
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  document.querySelectorAll("[data-install-app]").forEach(button => {
    button.hidden = true;
  });
}

window.addEventListener("appinstalled", () => {
  document.querySelectorAll("[data-install-app]").forEach(button => {
    button.hidden = true;
  });
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
