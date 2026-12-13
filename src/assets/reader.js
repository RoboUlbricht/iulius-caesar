(function () {
  var layers = [
    { id: 'toggle-la', cls: 'hide-la', key: 'caesar.hideLa' },
    { id: 'toggle-sk', cls: 'hide-sk', key: 'caesar.hideSk' },
    { id: 'toggle-notes', cls: 'hide-notes', key: 'caesar.hideNotes' }
  ];

  layers.forEach(function (layer) {
    var checkbox = document.getElementById(layer.id);
    if (!checkbox) return;

    if (checkbox.disabled) {
      document.body.classList.remove(layer.cls);
      checkbox.checked = false;
      return;
    }

    try {
      if (localStorage.getItem(layer.key) === '1') {
        document.body.classList.add(layer.cls);
        checkbox.checked = false;
      }
    } catch (e) {}

    checkbox.addEventListener('change', function () {
      var hidden = !checkbox.checked;
      document.body.classList.toggle(layer.cls, hidden);
      try {
        localStorage.setItem(layer.key, hidden ? '1' : '0');
      } catch (e) {}
    });
  });
})();
