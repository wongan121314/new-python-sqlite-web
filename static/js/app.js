/* Minimal vanilla JS for Fieldbase. Uses safe DOM APIs (no innerHTML with untrusted data). */
(function () {
  "use strict";

  function qs(sel, root) {
    return (root || document).querySelector(sel);
  }
  function qsa(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  // Mobile / tablet sidebar drawer toggle
  var menuBtn = qs("#mobileMenuBtn");
  var sidebar = qs("#sidebar");
  if (menuBtn && sidebar) {
    menuBtn.addEventListener("click", function () {
      sidebar.classList.toggle("open");
    });
  }

  // Confirmation prompts for destructive forms
  qsa("form[data-confirm]").forEach(function (form) {
    form.addEventListener("submit", function (ev) {
      var msg = form.getAttribute("data-confirm") || "Are you sure?";
      if (!window.confirm(msg)) {
        ev.preventDefault();
      }
    });
  });

  // Collapsible group headers
  qsa(".group-header").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var targetId = btn.getAttribute("data-target");
      var body = targetId ? qs("#" + targetId) : null;
      if (!body) return;
      var collapsed = body.classList.toggle("collapsed");
      btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      var caret = qs(".group-caret", btn);
      if (caret) {
        caret.textContent = collapsed ? "+" : "−";
      }
    });
  });

  // Expand / collapse all groups
  var expandAllBtn = qs("#expandAllGroups");
  var collapseAllBtn = qs("#collapseAllGroups");
  if (expandAllBtn) {
    expandAllBtn.addEventListener("click", function () {
      qsa(".group-body").forEach(function (el) { el.classList.remove("collapsed"); });
      qsa(".group-header").forEach(function (btn) {
        btn.setAttribute("aria-expanded", "true");
        var caret = qs(".group-caret", btn);
        if (caret) caret.textContent = "−";
      });
    });
  }
  if (collapseAllBtn) {
    collapseAllBtn.addEventListener("click", function () {
      qsa(".group-body").forEach(function (el) { el.classList.add("collapsed"); });
      qsa(".group-header").forEach(function (btn) {
        btn.setAttribute("aria-expanded", "false");
        var caret = qs(".group-caret", btn);
        if (caret) caret.textContent = "+";
      });
    });
  }

  // Select-all checkboxes for JSON export
  var selectAllBox = qs("#selectAllRows");
  if (selectAllBox) {
    selectAllBox.addEventListener("change", function () {
      var checked = selectAllBox.checked;
      qsa(".row-select-box").forEach(function (cb) { cb.checked = checked; });
    });
  }

  // Helper to build <select> with options safely
  function makeSelect(name, options, selectedValue, className) {
    var sel = document.createElement("select");
    sel.name = name;
    if (className) sel.className = className;
    options.forEach(function (opt) {
      var o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === selectedValue) o.selected = true;
      sel.appendChild(o);
    });
    return sel;
  }

  // Dynamic Filter & Sort row builders
  var filterContainer = qs("#filterRows");
  var addFilterBtn = qs("#addFilterBtn");
  if (filterContainer && addFilterBtn) {
    var colData = [];
    var opData = [];
    try {
      colData = JSON.parse(filterContainer.getAttribute("data-columns") || "[]");
      opData = JSON.parse(filterContainer.getAttribute("data-operators") || "[]");
    } catch (_e) {}

    function attachOpVisibility(row) {
      var opSel = qs("select[name='f_op'], select[data-role='op']", row);
      var valInput = qs("input[data-role='val']", row);
      var val2Input = qs("input[data-role='val2']", row);
      if (!opSel) return;
      function sync() {
        var op = opSel.value;
        var isUnary = (op === "is_empty" || op === "is_not_empty");
        if (valInput) valInput.style.display = isUnary ? "none" : "";
        if (val2Input) val2Input.style.display = (op === "between") ? "" : "none";
      }
      opSel.addEventListener("change", sync);
      sync();
    }

    qsa(".filter-row", filterContainer).forEach(function (row) {
      attachOpVisibility(row);
      var rm = qs(".remove-row-btn", row);
      if (rm) rm.addEventListener("click", function () { row.remove(); });
    });

    addFilterBtn.addEventListener("click", function () {
      var row = document.createElement("div");
      row.className = "filter-row";
      var fSel = makeSelect("f_field", colData.map(function (c) { return { value: c, label: c }; }), colData[0] || "");
      var oSel = makeSelect("f_op", opData.map(function (o) { return { value: o[0], label: o[1] }; }), "contains");
      oSel.setAttribute("data-role", "op");
      var v1 = document.createElement("input");
      v1.type = "text";
      v1.name = "f_val";
      v1.placeholder = "Value";
      v1.setAttribute("data-role", "val");
      var v2 = document.createElement("input");
      v2.type = "text";
      v2.name = "f_val2";
      v2.placeholder = "End value";
      v2.setAttribute("data-role", "val2");
      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "btn btn-sm remove-row-btn";
      rm.textContent = "Remove";
      rm.addEventListener("click", function () { row.remove(); });
      row.appendChild(fSel);
      row.appendChild(oSel);
      row.appendChild(v1);
      row.appendChild(v2);
      row.appendChild(rm);
      filterContainer.appendChild(row);
      attachOpVisibility(row);
    });
  }

  // Dynamic OR filter group builder
  var addGroupBtn = qs("#addFilterGroupBtn");
  var groupsWrap = qs("#filterGroupsWrap");
  if (addGroupBtn && groupsWrap && filterContainer) {
    var gCols = JSON.parse(filterContainer.getAttribute("data-columns") || "[]");
    var gOps = JSON.parse(filterContainer.getAttribute("data-operators") || "[]");
    var groupSeq = Date.now() % 10000;

    qsa(".remove-group-btn", groupsWrap).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var box = btn.closest(".filter-group-box");
        if (box) box.remove();
      });
    });

    addGroupBtn.addEventListener("click", function () {
      groupSeq += 1;
      var gid = "g" + String(groupSeq);
      var box = document.createElement("div");
      box.className = "filter-group-box";

      var idHidden = document.createElement("input");
      idHidden.type = "hidden";
      idHidden.name = "fg_id";
      idHidden.value = gid;
      box.appendChild(idHidden);

      var head = document.createElement("div");
      head.className = "filter-row";
      var label = document.createElement("strong");
      label.textContent = "Filter group logic:";
      var logicSel = makeSelect("fg_logic_" + gid, [
        { value: "OR", label: "Match ANY (OR)" },
        { value: "AND", label: "Match ALL (AND)" }
      ], "OR");
      var addCondBtn = document.createElement("button");
      addCondBtn.type = "button";
      addCondBtn.className = "btn btn-sm";
      addCondBtn.textContent = "+ Condition";
      var rmGroupBtn = document.createElement("button");
      rmGroupBtn.type = "button";
      rmGroupBtn.className = "btn btn-sm";
      rmGroupBtn.textContent = "Remove group";
      rmGroupBtn.addEventListener("click", function () { box.remove(); });
      head.appendChild(label);
      head.appendChild(logicSel);
      head.appendChild(addCondBtn);
      head.appendChild(rmGroupBtn);
      box.appendChild(head);

      function addClause() {
        var crow = document.createElement("div");
        crow.className = "filter-row";
        crow.appendChild(makeSelect("fg_field_" + gid, gCols.map(function (c) { return { value: c, label: c }; }), gCols[0] || ""));
        crow.appendChild(makeSelect("fg_op_" + gid, gOps.map(function (o) { return { value: o[0], label: o[1] }; }), "eq"));
        var iv1 = document.createElement("input");
        iv1.type = "text";
        iv1.name = "fg_val_" + gid;
        iv1.placeholder = "Value";
        var iv2 = document.createElement("input");
        iv2.type = "text";
        iv2.name = "fg_val2_" + gid;
        iv2.placeholder = "End (for between)";
        var rmC = document.createElement("button");
        rmC.type = "button";
        rmC.className = "btn btn-sm";
        rmC.textContent = "Remove";
        rmC.addEventListener("click", function () { crow.remove(); });
        crow.appendChild(iv1);
        crow.appendChild(iv2);
        crow.appendChild(rmC);
        box.appendChild(crow);
      }

      addCondBtn.addEventListener("click", addClause);
      addClause();
      addClause();
      groupsWrap.appendChild(box);
    });
  }

  // Dynamic Sort rows
  var sortContainer = qs("#sortRows");
  var addSortBtn = qs("#addSortBtn");
  if (sortContainer && addSortBtn) {
    var sCols = [];
    try { sCols = JSON.parse(sortContainer.getAttribute("data-columns") || "[]"); } catch (_e) {}

    qsa(".remove-sort-btn", sortContainer).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var r = btn.closest(".filter-row");
        if (r) r.remove();
      });
    });

    addSortBtn.addEventListener("click", function () {
      var row = document.createElement("div");
      row.className = "filter-row";
      row.appendChild(makeSelect("s_field", sCols.map(function (c) { return { value: c, label: c }; }), sCols[0] || ""));
      row.appendChild(makeSelect("s_dir", [
        { value: "ASC", label: "Ascending (A→Z / 0→9)" },
        { value: "DESC", label: "Descending (Z→A / 9→0)" }
      ], "ASC"));
      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "btn btn-sm";
      rm.textContent = "Remove";
      rm.addEventListener("click", function () { row.remove(); });
      row.appendChild(rm);
      sortContainer.appendChild(row);
    });
  }

  // Searchable Foreign Key selector
  qsa("input[data-fk-search]").forEach(function (input) {
    var timer = null;
    input.addEventListener("input", function () {
      var endpoint = input.getAttribute("data-fk-endpoint");
      var column = input.getAttribute("data-fk-column");
      var targetId = input.getAttribute("data-fk-select");
      var selectEl = targetId ? qs("#" + targetId) : null;
      if (!endpoint || !column || !selectEl) return;

      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        var url = endpoint + "?column=" + encodeURIComponent(column) + "&q=" + encodeURIComponent(input.value || "");
        fetch(url, { credentials: "same-origin" })
          .then(function (r) { return r.ok ? r.json() : { options: [] }; })
          .then(function (payload) {
            var currentVal = selectEl.value;
            while (selectEl.options.length > 0) selectEl.remove(0);
            var emptyOpt = document.createElement("option");
            emptyOpt.value = "";
            emptyOpt.textContent = "— Select referenced record —";
            selectEl.appendChild(emptyOpt);
            (payload.options || []).forEach(function (opt) {
              var o = document.createElement("option");
              o.value = opt.value;
              o.textContent = opt.label;
              if (opt.value === currentVal) o.selected = true;
              selectEl.appendChild(o);
            });
          })
          .catch(function () {});
      }, 220);
    });
  });

  // Form Builder interactive serialization
  var builderForm = qs("#formBuilderForm");
  if (builderForm) {
    var listEl = qs("#builderFieldList");
    var fieldsJsonInput = qs("#fieldsJsonInput");
    var attJsonInput = qs("#attachmentFieldsJsonInput");
    var attListEl = qs("#builderAttachmentList");

    function updateBuilderOrder() {
      var rows = qsa(".builder-row", listEl);
      var out = [];
      rows.forEach(function (row, idx) {
        out.push({
          column: row.getAttribute("data-column"),
          label: (qs("[data-b='label']", row) || {}).value || "",
          section: (qs("[data-b='section']", row) || {}).value || "General",
          editor: (qs("[data-b='editor']", row) || {}).value || "text",
          help_text: (qs("[data-b='help_text']", row) || {}).value || "",
          required: Boolean((qs("[data-b='required']", row) || {}).checked),
          readonly: Boolean((qs("[data-b='readonly']", row) || {}).checked),
          order: idx + 1,
          options: buildEditorOptions(row)
        });
      });
      if (fieldsJsonInput) fieldsJsonInput.value = JSON.stringify(out);

      var attOut = [];
      qsa(".att-builder-row", attListEl).forEach(function (row) {
        var name = ((qs("[data-a='name']", row) || {}).value || "").trim();
        if (!name) return;
        attOut.push({
          name: name,
          label: ((qs("[data-a='label']", row) || {}).value || name).trim(),
          section: ((qs("[data-a='section']", row) || {}).value || "Attachments").trim(),
          multiple: Boolean((qs("[data-a='multiple']", row) || {}).checked),
          help_text: ((qs("[data-a='help_text']", row) || {}).value || "").trim()
        });
      });
      if (attJsonInput) attJsonInput.value = JSON.stringify(attOut);
    }

    function syncBuilderRowOptions(row) {
      var ed = (qs("[data-b='editor']", row) || {}).value || "";
      var selWrap = qs(".builder-select-opts", row);
      var dmSel = qs("[data-b='display_mode']", row);
      var rngWrap = qs(".builder-range-opts", row);
      var fileWrap = qs(".builder-file-opts", row);
      if (selWrap) selWrap.style.display = (ed === "select" || ed === "multiselect") ? "" : "none";
      if (dmSel) dmSel.style.display = (ed === "select") ? "" : "none";
      if (rngWrap) rngWrap.style.display = (ed === "range") ? "grid" : "none";
      if (fileWrap) fileWrap.style.display = (ed === "file" || ed === "camera" || ed === "audio" || ed === "video" || ed === "signature") ? "grid" : "none";
    }

    function buildEditorOptions(row) {
      var ed = (qs("[data-b='editor']", row) || {}).value;
      var choicesVal = (qs("[data-b='choices']", row) || {}).value || "";
      if (ed === "select") {
        var dm = (qs("[data-b='display_mode']", row) || {}).value || "dropdown";
        return {
          choices: choicesVal.split(",").map(function (s) { return s.trim(); }).filter(Boolean),
          display_mode: dm === "radio" ? "radio" : "dropdown"
        };
      }
      if (ed === "multiselect") {
        return {
          choices: choicesVal.split(",").map(function (s) { return s.trim(); }).filter(Boolean)
        };
      }
      if (ed === "range") {
        var rMin = Number((qs("[data-b='range_min']", row) || {}).value);
        var rMax = Number((qs("[data-b='range_max']", row) || {}).value);
        var rStep = Number((qs("[data-b='range_step']", row) || {}).value);
        var rUnit = ((qs("[data-b='range_unit']", row) || {}).value || "").trim();
        var rShow = qs("[data-b='range_show_value']", row);
        var rInput = qs("[data-b='range_show_input']", row);
        return {
          min: isFinite(rMin) ? rMin : 0,
          max: isFinite(rMax) && rMax > (isFinite(rMin) ? rMin : 0) ? rMax : (isFinite(rMin) ? rMin + 100 : 100),
          step: isFinite(rStep) && rStep > 0 ? rStep : 1,
          unit: rUnit,
          show_value: rShow ? Boolean(rShow.checked) : true,
          show_number_input: rInput ? Boolean(rInput.checked) : true
        };
      }
      if (ed === "file" || ed === "camera" || ed === "audio" || ed === "video" || ed === "signature") {
        var mimeVal = (qs("[data-b='allowed_mime_types']", row) || {}).value || "";
        var extVal = (qs("[data-b='allowed_extensions']", row) || {}).value || "";
        var maxMbVal = Number((qs("[data-b='max_file_size_mb']", row) || {}).value);
        var multBox = qs("[data-b='multiple']", row);
        var smSel = qs("[data-b='storage_mode']", row);
        return {
          allowed_mime_types: mimeVal.split(",").map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean),
          allowed_extensions: extVal.split(",").map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean),
          max_file_size_mb: isFinite(maxMbVal) && maxMbVal > 0 ? maxMbVal : 25,
          multiple: multBox ? Boolean(multBox.checked) : false,
          storage_mode: smSel && smSel.value === "blob" ? "blob" : "managed"
        };
      }
      if (ed === "checkbox") {
        return { true_value: 1, false_value: 0 };
      }
      return {};
    }

    if (listEl) {
      qsa(".builder-row", listEl).forEach(syncBuilderRowOptions);
      listEl.addEventListener("change", function (ev) {
        if (ev.target && ev.target.matches("[data-b='editor']")) {
          var row = ev.target.closest(".builder-row");
          if (row) syncBuilderRowOptions(row);
        }
      });
      listEl.addEventListener("click", function (ev) {
        var target = ev.target;
        var row = target.closest(".builder-row");
        if (!row) return;
        if (target.matches("[data-act='up']") && row.previousElementSibling) {
          listEl.insertBefore(row, row.previousElementSibling);
        } else if (target.matches("[data-act='down']") && row.nextElementSibling) {
          listEl.insertBefore(row.nextElementSibling, row);
        } else if (target.matches("[data-act='remove']")) {
          row.remove();
        }
      });
    }

    var addAttBtn = qs("#addAttFieldBtn");
    if (addAttBtn && attListEl) {
      addAttBtn.addEventListener("click", function () {
        var row = document.createElement("div");
        row.className = "filter-row att-builder-row";
        var n = document.createElement("input"); n.type = "text"; n.placeholder = "field_key"; n.setAttribute("data-a", "name");
        var l = document.createElement("input"); l.type = "text"; l.placeholder = "Display label"; l.setAttribute("data-a", "label");
        var s = document.createElement("input"); s.type = "text"; s.value = "Attachments"; s.setAttribute("data-a", "section");
        var lbl = document.createElement("label");
        var cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = true; cb.setAttribute("data-a", "multiple");
        lbl.appendChild(cb);
        lbl.appendChild(document.createTextNode(" Allow multiple"));
        var rm = document.createElement("button"); rm.type = "button"; rm.className = "btn btn-sm"; rm.textContent = "Remove";
        rm.addEventListener("click", function () { row.remove(); });
        row.appendChild(n); row.appendChild(l); row.appendChild(s); row.appendChild(lbl); row.appendChild(rm);
        attListEl.appendChild(row);
      });
    }

    if (attListEl) {
      qsa(".remove-att-row", attListEl).forEach(function (btn) {
        btn.addEventListener("click", function () {
          var r = btn.closest(".att-builder-row");
          if (r) r.remove();
        });
      });
    }

    builderForm.addEventListener("submit", function () {
      updateBuilderOrder();
    });
  }

  // Export selected rows button on table data view
  var exportSelBtn = qs("#exportSelectedJsonBtn");
  if (exportSelBtn) {
    exportSelBtn.addEventListener("click", function () {
      var form = qs("#selectedRowsForm");
      if (!form) return;
      var checked = qsa(".row-select-box:checked", form);
      if (checked.length === 0) {
        window.alert("Select at least one record checkbox to export selected records as JSON.");
        return;
      }
      form.submit();
    });
  }

  // Inline delete buttons inside Table, List, Grid, and Grouped views (avoids nested <form> tags)
  var rowDeleteForm = qs("#rowDeleteForm");
  var rowDeletePkInput = qs("#rowDeletePkInput");
  if (rowDeleteForm && rowDeletePkInput) {
    qsa(".delete-record-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var pk = btn.getAttribute("data-delete-pk") || "";
        var tname = btn.getAttribute("data-table-name") || "this table";
        if (!pk) return;
        if (!window.confirm("Permanently delete this record from '" + tname + "'? This action cannot be undone.")) {
          return;
        }
        rowDeletePkInput.value = pk;
        rowDeleteForm.submit();
      });
    });
  }

  // Populate selected/captured filename into its companion text field
  qsa("input[data-media-ref-target]").forEach(function (fileInput) {
    fileInput.addEventListener("change", function () {
      var targetId = fileInput.getAttribute("data-media-ref-target");
      var targetEl = targetId ? qs("#" + targetId) : null;
      if (!targetEl || !fileInput.files || !fileInput.files.length) return;
      targetEl.value = fileInput.files[0].name || "";
    });
  });

  // Column chooser helpers (keep at least one column checked + Show all button)
  var colBoxes = qsa(".col-chooser-box");
  var selectAllColsBtn = qs("#selectAllColsBtn");
  if (selectAllColsBtn && colBoxes.length) {
    selectAllColsBtn.addEventListener("click", function () {
      colBoxes.forEach(function (cb) { cb.checked = true; });
    });
  }
  if (colBoxes.length) {
    colBoxes.forEach(function (cb) {
      cb.addEventListener("change", function () {
        var checkedCount = colBoxes.filter(function (box) { return box.checked; }).length;
        if (checkedCount === 0) {
          cb.checked = true;
        }
      });
    });
  }

  // Live value readout & paired exact number input sync for range sliders
  qsa(".range-widget").forEach(function (widget) {
    var slider = qs("[data-range-slider]", widget);
    var output = qs("[data-range-output]", widget);
    var numInput = qs("[data-range-number]", widget);
    var unit = widget.getAttribute("data-range-unit") || "";
    if (!slider) return;
    function syncFromSlider() {
      if (output) output.textContent = String(slider.value) + unit;
      if (numInput) numInput.value = slider.value;
    }
    slider.addEventListener("input", syncFromSlider);
    slider.addEventListener("change", syncFromSlider);
    if (numInput) {
      numInput.addEventListener("input", function () {
        if (numInput.value !== "") {
          slider.value = numInput.value;
          if (output) output.textContent = String(numInput.value) + unit;
        }
      });
    }
  });

  // Inline column option panels on Create Table & Edit Schema pages
  function syncSchemaTypeBlock(selectEl) {
    var block = selectEl.closest(".schema-col-block");
    if (!block) return;
    var val = String(selectEl.value || "").toUpperCase();
    var rng = qs(".schema-opt-range", block);
    var sel = qs(".schema-opt-select", block);
    var dm = qs(".schema-opt-display-mode", block);
    var fil = qs(".schema-opt-file", block);
    var isRange = (val === "RANGE" || val === "SLIDER");
    var isSelect = (val === "SELECT" || val === "SINGLE_CHOICE" || val === "MULTISELECT");
    var isFile = (val === "FILE" || val === "IMAGE" || val === "AUDIO" || val === "VIDEO" || val === "SIGNATURE");
    if (rng) rng.style.display = isRange ? "grid" : "none";
    if (sel) sel.style.display = isSelect ? "flex" : "none";
    if (dm) dm.style.display = (val === "SELECT" || val === "SINGLE_CHOICE") ? "" : "none";
    if (fil) fil.style.display = isFile ? "grid" : "none";
  }
  qsa(".schema-type-select").forEach(function (selEl) {
    syncSchemaTypeBlock(selEl);
    selEl.addEventListener("change", function () { syncSchemaTypeBlock(selEl); });
  });

  // Interactive multiselect checkbox widgets synced to hidden JSON array input
  qsa("[data-multiselect-widget]").forEach(function (widget) {
    var hidden = qs("[data-multiselect-hidden]", widget);
    var cbs = qsa("[data-multiselect-cb]", widget);
    if (!hidden || !cbs.length) return;
    var raw = widget.getAttribute("data-initial-value") || "";
    var selected = [];
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          selected = parsed.map(function (item) { return String(item); });
        } else {
          selected = [String(parsed)];
        }
      } catch (_e) {
        selected = raw.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
      }
    }
    cbs.forEach(function (cb) {
      if (selected.indexOf(cb.value) !== -1) cb.checked = true;
    });
    function syncHidden() {
      var vals = cbs.filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
      hidden.value = JSON.stringify(vals);
    }
    syncHidden();
    cbs.forEach(function (cb) {
      cb.addEventListener("change", syncHidden);
    });
  });
})();
