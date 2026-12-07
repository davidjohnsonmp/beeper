'use strict';

// Apple Calendar and Apple Reminders, through JavaScript for Automation.
// macOS asks once whether Inbox may control each app.

const { jxa } = require('./osa');

const CALENDARS_SCRIPT = `
function run(argv) {
  var Cal = Application('Calendar');
  var out = [];
  var cals = Cal.calendars();
  for (var i = 0; i < cals.length; i++) {
    var c = cals[i];
    out.push({ name: safe(function () { return c.name(); }, ''), writable: safe(function () { return c.writable(); }, true) });
  }
  return JSON.stringify(out);
}`;

const ADD_EVENT_SCRIPT = `
function run(argv) {
  var p = input(argv);
  var Cal = Application('Calendar');
  var cal = null;
  if (p.calendar) { try { cal = Cal.calendars.whose({ name: p.calendar })()[0] || null; } catch (e) { cal = null; } }
  if (!cal) {
    var cals = Cal.calendars();
    for (var i = 0; i < cals.length; i++) { if (safe(function () { return cals[i].writable(); }, true)) { cal = cals[i]; break; } }
  }
  if (!cal) throw new Error('No calendar you can add events to was found.');
  var props = { summary: p.title, startDate: new Date(p.start), endDate: new Date(p.end), alldayEvent: !!p.allDay };
  if (p.notes) props.description = p.notes;
  if (p.location) props.location = p.location;
  var ev = Cal.Event(props);
  cal.events.push(ev);
  return JSON.stringify({ ok: true, uid: safe(function () { return ev.uid(); }, ''), calendar: safe(function () { return cal.name(); }, '') });
}`;

const LIST_FIND = `
function findList(R, name, create) {
  var list = null;
  try { list = R.lists.whose({ name: name })()[0] || null; } catch (e) { list = null; }
  if (!list && create) { list = R.List({ name: name }); R.lists.push(list); list = R.lists.whose({ name: name })()[0]; }
  return list;
}
`;

const TODOS_SCRIPT = `${LIST_FIND}
function run(argv) {
  var p = input(argv);
  var R = Application('Reminders');
  var list = findList(R, p.list, false);
  if (!list) return JSON.stringify([]);
  var open = list.reminders.whose({ completed: false });
  var ids = open.id(), names = open.name(), bodies = open.body(), dues = open.dueDate(), alldays = open.alldayDueDate();
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    var due = dues[i] || alldays[i] || null;
    out.push({ id: ids[i], title: names[i], notes: bodies[i] || '', due: due ? due.toISOString() : null, allDay: !dues[i] && !!alldays[i] });
  }
  return JSON.stringify(out);
}`;

const ADD_TODO_SCRIPT = `${LIST_FIND}
function run(argv) {
  var p = input(argv);
  var R = Application('Reminders');
  var list = findList(R, p.list, true);
  var props = { name: p.title };
  if (p.notes) props.body = p.notes;
  if (p.due) { if (p.allDay) props.alldayDueDate = new Date(p.due); else props.dueDate = new Date(p.due); }
  var r = R.Reminder(props);
  list.reminders.push(r);
  return JSON.stringify({ ok: true, id: safe(function () { return r.id(); }, '') });
}`;

const COMPLETE_TODO_SCRIPT = `${LIST_FIND}
function run(argv) {
  var p = input(argv);
  var R = Application('Reminders');
  var list = findList(R, p.list, false);
  var r = null;
  if (list) { try { r = list.reminders.byId(p.id); r.name(); } catch (e) { r = null; } }
  if (!r) { try { r = R.reminders.byId(p.id); r.name(); } catch (e) { r = null; } }
  if (!r) throw new Error('That to-do was not found in Reminders.');
  r.completed = !!p.completed;
  return JSON.stringify({ ok: true });
}`;

const calendar = {
  list: () => jxa(CALENDARS_SCRIPT, {}, { timeout: 30000, app: 'Calendar' }),
  add: (event) => jxa(ADD_EVENT_SCRIPT, event, { timeout: 30000, app: 'Calendar' }),
};

const reminders = {
  list: (listName) => jxa(TODOS_SCRIPT, { list: listName }, { timeout: 45000, app: 'Reminders' }),
  add: (listName, todo) => jxa(ADD_TODO_SCRIPT, { list: listName, ...todo }, { timeout: 30000, app: 'Reminders' }),
  complete: (listName, id, completed = true) => jxa(COMPLETE_TODO_SCRIPT, { list: listName, id, completed }, { timeout: 30000, app: 'Reminders' }),
};

module.exports = {
  calendar,
  reminders,
  _scripts: { CALENDARS_SCRIPT, ADD_EVENT_SCRIPT, TODOS_SCRIPT, ADD_TODO_SCRIPT, COMPLETE_TODO_SCRIPT },
};
