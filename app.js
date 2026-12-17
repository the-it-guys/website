// The I.T. Guys LLC: workflow walkthrough and contact form submission.
(function () {
  'use strict';

  var CONTACT_ENDPOINT = '/api/contact';
  var TO_EMAIL = 'admin@theitguys.xyz';
  var PHONE_DISPLAY = '+1 (302) 337-4959';
  var REQUEST_TIMEOUT_MS = 15000;
  var STEP_INTERVAL_MS = 2600;
  var EMAIL_RE = /^[^\s@<>()[\]\\,;:\"]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

  var STEPS = [
    {
      label: 'Intake agent',
      human: false,
      detail: 'New complaint by email: a customer was charged a $35 overdraft fee twice in the same week.'
    },
    {
      label: 'Profile agent',
      human: false,
      detail: 'Adds context: long-standing checking customer, two earlier contacts this month, no vulnerability flags.'
    },
    {
      label: 'Router agent',
      human: false,
      detail: 'Matches the fee dispute skill and routes the case to the Fees agent.'
    },
    {
      label: 'Fees agent',
      human: false,
      detail: 'Confirms the duplicate charge on the statement and drafts a refund and reply.'
    },
    {
      label: 'Reviewer agent',
      human: false,
      detail: "The reply is missing the customer's right to escalate. Sent back to the Fees agent to revise."
    },
    {
      label: 'Fees agent',
      human: false,
      detail: 'Adds the escalation notice and resubmits the draft.'
    },
    {
      label: 'Reviewer agent',
      human: false,
      detail: 'Draft now meets policy, tone and deadline checks. Passed to a complaints officer.'
    },
    {
      label: 'Complaints officer',
      human: true,
      detail: 'Waiting for a complaints officer to approve the $35 refund and the reply.'
    },
    {
      label: 'Resolution agent',
      human: false,
      detail: "Refund posted, reply sent and case closed. The reviewer's fix is added to the fee dispute skill so the next draft gets it right first time."
    }
  ];

  var NODES = [
    ['intake'],
    ['profile'],
    ['router', 'skills'],
    ['fees'],
    ['reviewer'],
    ['fees'],
    ['reviewer'],
    ['officer'],
    ['resolution', 'skills']
  ];

  var WIRES = [
    ['w1'],
    ['w2'],
    ['w3', 'w4', 'w5a', 'w6'],
    ['w9', 'w12a', 'w13'],
    ['w14a', 'w14b', 'w14c'],
    ['w9', 'w12a', 'w13'],
    ['w15'],
    ['w16'],
    ['w17a', 'w17b', 'w17c']
  ];

  function initWorkflow() {
    var nodes = document.querySelectorAll('[data-n]');
    var wires = document.querySelectorAll('[data-w]');
    var items = document.querySelectorAll('#steps > li');
    var detailBar = document.getElementById('detail-bar');
    var detailWho = document.getElementById('detail-who');
    var detailText = document.getElementById('detail-text');
    var stepNum = document.getElementById('step-num');
    var toggleBtn = document.getElementById('anim-toggle');
    var prevBtn = document.getElementById('anim-prev');
    var nextBtn = document.getElementById('anim-next');

    if (!items.length) return;

    var motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var active = motionQuery && motionQuery.matches ? 7 : 0;
    var userPaused = Boolean(motionQuery && motionQuery.matches);
    var timer = null;

    function isRunning() {
      return !userPaused && !document.hidden;
    }

    function stopTimer() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }

    function startTimer() {
      stopTimer();
      if (!isRunning()) return;
      timer = setInterval(function () {
        active = (active + 1) % STEPS.length;
        render();
      }, STEP_INTERVAL_MS);
    }

    function render() {
      var flowing = isRunning();
      var activeNodes = NODES[active];
      var activeWires = WIRES[active];

      nodes.forEach(function (el) {
        el.classList.toggle('on', activeNodes.indexOf(el.dataset.n) >= 0);
      });

      wires.forEach(function (el) {
        var on = activeWires.indexOf(el.dataset.w) >= 0;
        el.classList.toggle('on', on);
        el.classList.toggle('flow', on && flowing);
      });

      items.forEach(function (li, i) {
        li.classList.toggle('on', i === active);
        li.classList.toggle('done', i < active);
        if (i === active) {
          li.setAttribute('aria-current', 'step');
        } else {
          li.removeAttribute('aria-current');
        }
        var conn = li.querySelector('.conn');
        if (conn) {
          conn.classList.toggle('lit', i <= active);
          conn.classList.toggle('flow', i === active && flowing);
        }
      });

      var step = STEPS[active];
      if (detailBar) {
        detailBar.setAttribute('aria-live', userPaused ? 'polite' : 'off');
      }
      if (detailWho) {
        detailWho.textContent = step.label;
        detailWho.classList.toggle('is-human', step.human);
      }
      if (detailText) {
        detailText.textContent = step.detail;
      }
      if (stepNum) {
        stepNum.textContent = String(active + 1);
      }
      if (toggleBtn) {
        toggleBtn.textContent = userPaused ? 'Play animation' : 'Pause animation';
      }
    }

    function jumpTo(index) {
      active = ((index % STEPS.length) + STEPS.length) % STEPS.length;
      userPaused = true;
      stopTimer();
      render();
    }

    if (toggleBtn) {
      toggleBtn.addEventListener('click', function () {
        userPaused = !userPaused;
        if (userPaused) {
          stopTimer();
        } else {
          startTimer();
        }
        render();
      });
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', function () {
        jumpTo(active - 1);
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener('click', function () {
        jumpTo(active + 1);
      });
    }

    items.forEach(function (li) {
      li.addEventListener('click', function () {
        var idx = Number(li.dataset.step);
        if (!Number.isNaN(idx)) jumpTo(idx);
      });
    });

    nodes.forEach(function (node) {
      if (!node.dataset.steps) return;
      var targets = node.dataset.steps.split(',').map(Number).filter(function (n) {
        return !Number.isNaN(n);
      });
      if (!targets.length) return;
      node.addEventListener('click', function () {
        var pos = targets.indexOf(active);
        var nextTarget = pos >= 0 ? targets[(pos + 1) % targets.length] : targets[0];
        jumpTo(nextTarget);
      });
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        stopTimer();
      } else {
        startTimer();
      }
      render();
    });

    if (motionQuery && typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', function (event) {
        if (event.matches) {
          userPaused = true;
          stopTimer();
          render();
        }
      });
    }

    render();
    startTimer();
  }

  function initForm() {
    var form = document.getElementById('contact-form');
    var status = document.getElementById('form-status');
    var submitBtn = document.getElementById('contact-submit');
    if (!form || !status || !submitBtn) return;

    // Use accessible inline validation errors when JS runs; keep native HTML5 validation when JS is off.
    form.noValidate = true;

    var defaultBtnText = submitBtn.textContent;
    var submitting = false;
    var fields = Array.prototype.slice.call(
      form.querySelectorAll('input[name]:not([name="botcheck"]), textarea[name]')
    );

    fields.forEach(function (field) {
      field.dataset.baseDescribedBy = field.getAttribute('aria-describedby') || '';
    });

    function setStatus(kind, message) {
      status.classList.remove('status-pending', 'status-ok', 'status-error');
      if (kind) status.classList.add('status-' + kind);
      if (kind === 'error') {
        status.setAttribute('role', 'alert');
        status.setAttribute('aria-live', 'assertive');
      } else {
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
      }
      status.textContent = message || '';
    }

    function setFieldError(field, message) {
      var errEl = document.getElementById(field.id + '-err');
      var base = field.dataset.baseDescribedBy || '';
      if (message) {
        field.setAttribute('aria-invalid', 'true');
        if (errEl) {
          errEl.textContent = message;
          field.setAttribute('aria-describedby', base ? errEl.id + ' ' + base : errEl.id);
        }
      } else {
        field.removeAttribute('aria-invalid');
        if (errEl) errEl.textContent = '';
        if (base) {
          field.setAttribute('aria-describedby', base);
        } else {
          field.removeAttribute('aria-describedby');
        }
      }
    }

    function getFieldError(field) {
      var value = field.value.trim();
      if (field.name === 'name') {
        if (!value) return 'Enter your full name.';
        if (value.length > 120) return 'Full name must be 120 characters or fewer.';
      } else if (field.name === 'email') {
        if (!value) return 'Enter your work email address.';
        if (value.length > 254 || !EMAIL_RE.test(value)) {
          return 'Enter a valid email address, such as name@company.com.';
        }
      } else if (field.name === 'company') {
        if (value.length > 120) return 'Company name must be 120 characters or fewer.';
      } else if (field.name === 'message') {
        if (!value) return 'Tell us briefly how we can help.';
        if (value.length < 5) return 'Enter at least 5 characters so we know how to help.';
        if (value.length > 4000) return 'Message must be 4,000 characters or fewer.';
      }
      return '';
    }

    fields.forEach(function (field) {
      field.addEventListener('input', function () {
        if (field.getAttribute('aria-invalid') === 'true') {
          setFieldError(field, getFieldError(field));
        }
      });
    });

    function validateAll() {
      var firstInvalid = null;
      var errorCount = 0;
      fields.forEach(function (field) {
        var msg = getFieldError(field);
        setFieldError(field, msg);
        if (msg) {
          errorCount += 1;
          if (!firstInvalid) firstInvalid = field;
        }
      });

      if (firstInvalid) {
        setStatus(
          'error',
          errorCount === 1
            ? 'Please fix the highlighted field before sending.'
            : 'Please fix the ' + errorCount + ' highlighted fields before sending.'
        );
        firstInvalid.focus();
        return false;
      }
      return true;
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (submitting) return;

      var botcheck = form.querySelector('input[name="botcheck"]');
      if (botcheck && botcheck.checked) {
        form.reset();
        fields.forEach(function (field) { setFieldError(field, ''); });
        setStatus('ok', 'Thank you. Your request has been sent, and we will be in touch shortly.');
        return;
      }

      if (!validateAll()) return;

      var formData = new FormData(form);
      var payload = {
        name: String(formData.get('name') || '').trim(),
        email: String(formData.get('email') || '').trim(),
        company: String(formData.get('company') || '').trim(),
        message: String(formData.get('message') || '').trim(),
        botcheck: ''
      };

      submitting = true;
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
      submitBtn.textContent = 'Sending…';
      setStatus('pending', 'Sending your request…');

      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timeoutId = controller
        ? setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS)
        : null;

      fetch(CONTACT_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined
      })
        .then(function (response) {
          return response
            .json()
            .catch(function () { return {}; })
            .then(function (body) {
              if (!response.ok || !body.ok) {
                var err = new Error(body.error || 'Request failed');
                err.userMessage = typeof body.error === 'string'
                  ? body.error
                  : response.status === 429
                    ? 'You have sent several requests recently. Please wait a few minutes and try again, or email us at ' + TO_EMAIL + '.'
                    : null;
                throw err;
              }
              return body;
            });
        })
        .then(function () {
          form.reset();
          fields.forEach(function (field) { setFieldError(field, ''); });
          setStatus('ok', 'Thank you. Your request has been sent, and we will be in touch shortly.');
        })
        .catch(function (err) {
          if (err && err.name === 'AbortError') {
            setStatus('error', 'The request timed out. Please try again, or email us at ' + TO_EMAIL + '.');
          } else if (err && err.userMessage) {
            setStatus('error', err.userMessage);
          } else {
            setStatus('error', 'Your request could not be sent. Please email us at ' + TO_EMAIL + ' or call ' + PHONE_DISPLAY + '.');
          }
        })
        .finally(function () {
          if (timeoutId !== null) clearTimeout(timeoutId);
          submitting = false;
          submitBtn.disabled = false;
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = defaultBtnText;
        });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initWorkflow();
    initForm();
  });
})();
