'use strict';

// config/nodemailer exports { transporter, sendResetPasswordEmail }.
const { transporter } = require('../config/nodemailer');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const sendExpiryEmail = async (userEmail, userName, documentTitle, expiryDate) => {
  const formattedDate = new Date(expiryDate).toDateString();
  const safeName = escapeHtml(userName || 'there');
  const safeTitle = escapeHtml(documentTitle || 'Your document');
  const subjectTitle = String(documentTitle || 'Your document').replace(/[\r\n]+/g, ' ').slice(0, 120);

  const mailOptions = {
    from: `"Cachet" <${process.env.EMAIL_USER}>`,
    to: userEmail,
    subject: `Document expiring soon: ${subjectTitle}`,
    text:
      `Hi ${userName || 'there'},\n\n` +
      `Your document "${documentTitle}" is expiring soon.\n` +
      `Expiry date: ${formattedDate}\n\n` +
      'Please log in to Cachet to renew or update this document.\n\n— Cachet',
    html: `
      <div style="font-family: Arial, sans-serif; padding: 20px;">
        <h2>Hi ${safeName},</h2>
        <p>Your document <strong>&quot;${safeTitle}&quot;</strong> is expiring soon.</p>
        <p><strong>Expiry Date:</strong> ${escapeHtml(formattedDate)}</p>
        <p>Please log in to Cachet to renew or update this document.</p>
        <br/>
        <p>— Cachet</p>
      </div>
    `,
  };

  try {
    await transporter.sendMail(mailOptions);
    return true;
  } catch (error) {
    console.error('Expiry reminder email failed:', error.message);
    return false;
  }
};

module.exports = sendExpiryEmail;
module.exports.escapeHtml = escapeHtml;
