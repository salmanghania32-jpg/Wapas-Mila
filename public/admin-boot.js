setTimeout(function () {
  if (globalThis.__WM_ADMIN_READY) return;
  var boot = document.getElementById("viewBoot");
  var status = document.getElementById("adminBootStatus");
  var signin = document.getElementById("viewSignin");
  if (status) {
    status.textContent = "Still loading authentication services. If this takes long, check your network or open the portal in a new tab.";
  }
  if (boot && signin) {
    boot.hidden = true;
    signin.hidden = false;
  }
}, 4500);
