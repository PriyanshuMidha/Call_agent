// Call results a staff member can pick. Each maps to a shop status, which maps to a color.
//   not_called -> red, not_picked -> yellow, picked -> green
// Edit these lists to change the buttons staff see.
const OUTCOMES = {
  picked: ['Picked'],
  not_picked: ['Not picked', 'Rejected'],
};

const STATUSES = ['not_called', 'not_picked', 'picked'];

function statusFor(outcome) {
  if (OUTCOMES.picked.includes(outcome)) return 'picked';
  if (OUTCOMES.not_picked.includes(outcome)) return 'not_picked';
  return null;
}

module.exports = { OUTCOMES, STATUSES, statusFor };
