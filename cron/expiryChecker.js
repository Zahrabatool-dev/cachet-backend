'use strict';

const cron = require('node-cron');
const Document = require('../models/Document');
const sendExpiryEmail = require('../utils/sendExpiryEmail');
const logActivity = require('../utils/logActivity');

const REMINDER_DAYS_BEFORE = 30;

/**
 * Sends reminders for documents expiring within 30 days. A document is only
 * marked reminderSent after the email actually succeeds, so failures are
 * retried on the next run. Returns { checked, sent, failed }.
 */
const checkExpiringDocuments = async () => {
  const summary = { checked: 0, sent: 0, failed: 0 };
  try {
    const today = new Date();
    const reminderDate = new Date(today.getTime() + REMINDER_DAYS_BEFORE * 24 * 60 * 60 * 1000);

    const expiringDocuments = await Document.find({
      expiryDate: { $ne: null, $gte: today, $lte: reminderDate },
      reminderSent: { $ne: true },
    }).populate('userId', 'name email');

    summary.checked = expiringDocuments.length;

    for (const doc of expiringDocuments) {
      const owner = doc.userId;
      if (!owner || !owner.email) {
        summary.failed += 1;
        continue;
      }
      const emailSent = await sendExpiryEmail(owner.email, owner.name, doc.title, doc.expiryDate);
      if (!emailSent) {
        summary.failed += 1;
        continue;
      }
      doc.reminderSent = true;
      doc.reminderSentAt = new Date();
      await doc.save();
      summary.sent += 1;
      await logActivity(owner._id, doc._id, 'expiry_reminder', {
        metadata: { expiryDate: doc.expiryDate },
      });
    }

    console.log(
      `Expiry check complete: checked=${summary.checked} sent=${summary.sent} failed=${summary.failed}`
    );
  } catch (error) {
    console.error('Expiry check failed:', error.message);
    summary.failed += 1;
  }
  return summary;
};

let scheduled = false;
const startExpiryCron = () => {
  // On Vercel the platform cron calls /api/cron/expiry-check instead;
  // node-cron timers do not survive serverless invocations.
  if (process.env.VERCEL === '1' || scheduled) return;
  cron.schedule('0 20 * * *', checkExpiringDocuments);
  scheduled = true;
  console.log('Expiry reminder cron job scheduled');
};

module.exports = { startExpiryCron, checkExpiringDocuments };
