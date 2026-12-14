
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const db = require("./database");

const {
    oauth2Client,
    getGoogleAuthUrl
} = require("./google-auth");

const { google } = require("googleapis");

const app = express();
const PORT = 5000;

// ======================================
// MIDDLEWARE
// ======================================
let isBulkSending = false;
app.use(cors());
app.use(express.json());
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = [
            "application/pdf",
            "application/msword",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ];

        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error("Only PDF and Word documents are allowed."));
        }
    }
});
// ======================================
// HEALTH CHECK
// ======================================

app.get("/", (req, res) => {
    res.send("Email Sender Backend is running!");
});

// ======================================
// RECIPIENT APIs
// ======================================

// Get all recipients
app.get("/api/recipients", (req, res) => {
    try {
        const recipients = db.prepare(`
            SELECT *
            FROM recipients
            ORDER BY id DESC
        `).all();

        res.json(recipients);

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not load recipients."
        });
    }
});

// Get pending recipients
app.get("/api/recipients/pending", (req, res) => {
    try {
        const recipients = db.prepare(`
            SELECT id, email
            FROM recipients
            WHERE status = 'Pending'
            ORDER BY id ASC
        `).all();

        res.json({
            success: true,
            recipients
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not load pending recipients."
        });
    }
});


// Add recipient
app.post("/api/recipients", (req, res) => {
    const email = String(req.body.email || "")
        .trim()
        .toLowerCase();

    const consent = req.body.consent === true ? 1 : 0;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({
            success: false,
            message: "Please enter a valid email address."
        });
    }

    try {
        const result = db.prepare(`
            INSERT INTO recipients (email, consent)
            VALUES (?, ?)
        `).run(email, consent);

        res.status(201).json({
            success: true,
            message: "Recipient added successfully!",
            id: result.lastInsertRowid,
            consent: consent
        });

    } catch (error) {
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                success: false,
                message: "This email address already exists."
            });
        }

        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not add recipient."
        });
    }
});

// Delete recipient and its Pending history
app.delete("/api/recipients/:id", (req, res) => {
    const deleteRecipient = db.transaction((id) => {
        const recipient = db.prepare(`
            SELECT email
            FROM recipients
            WHERE id = ?
        `).get(id);

        if (!recipient) {
            return false;
        }

        db.prepare(`
            DELETE FROM email_history
            WHERE recipient_email = ?
            AND status = 'Pending'
        `).run(recipient.email);

        db.prepare(`
            DELETE FROM recipients
            WHERE id = ?
        `).run(id);

        return true;
    });

    try {
        const deleted = deleteRecipient(req.params.id);

        if (!deleted) {
            return res.status(404).json({
                success: false,
                message: "Recipient not found."
            });
        }

        res.json({
            success: true,
            message: "Recipient deleted successfully."
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not delete recipient."
        });
    }
});

// ======================================
// EMAIL CONFIGURATION APIs
// ======================================

// Get email configuration
app.get("/api/configuration", (req, res) => {
    try {
        const config = db.prepare(`
            SELECT sender_name, subject, message, signature
            FROM email_configuration
            WHERE id = 1
        `).get();

        res.json(config || {});

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not load email configuration."
        });
    }
});

// Save email configuration
app.post("/api/configuration", (req, res) => {
    const {
        sender_name,
        subject,
        message,
        signature
    } = req.body;

    try {
        db.prepare(`
            INSERT INTO email_configuration
            (id, sender_name, subject, message, signature)
            VALUES (1, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                sender_name = excluded.sender_name,
                subject = excluded.subject,
                message = excluded.message,
                signature = excluded.signature
        `).run(
            sender_name || "",
            subject || "",
            message || "",
            signature || ""
        );

        res.json({
            success: true,
            message: "Email configuration saved successfully."
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not save email configuration."
        });
    }
});

// ======================================
// EMAIL HISTORY APIs
// ======================================

// Get email history
app.get("/api/history", (req, res) => {
    try {
        const history = db.prepare(`
            SELECT
                id,
                recipient_email AS email,
                subject,
                status,
                created_at AS date
            FROM email_history
            ORDER BY id DESC
        `).all();

        res.json(history);

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not load email history."
        });
    }
});

// Add email history entry
app.post("/api/history", (req, res) => {
    const { email, subject, status } = req.body;

    if (!email || !status) {
        return res.status(400).json({
            success: false,
            message: "Email and status are required."
        });
    }

    try {
        const result = db.prepare(`
            INSERT INTO email_history
            (recipient_email, subject, status)
            VALUES (?, ?, ?)
        `).run(
            email.trim().toLowerCase(),
            subject || "",
            status
        );

        res.status(201).json({
            success: true,
            id: result.lastInsertRowid
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not save email history."
        });
    }
});

// ======================================
// SENDING PAUSE / RESUME APIs
// ======================================

// Get sending status
app.get("/api/sending-status", (req, res) => {
    try {
        const settings = db.prepare(`
            SELECT is_paused
            FROM sending_settings
            WHERE id = 1
        `).get();

        res.json({
            isPaused: Boolean(settings?.is_paused)
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not load sending status."
        });
    }
});

// Pause sending
app.post("/api/sending-status/pause", (req, res) => {
    try {
        db.prepare(`
            UPDATE sending_settings
            SET is_paused = 1
            WHERE id = 1
        `).run();

        res.json({
            success: true,
            message: "Sending paused."
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not pause sending."
        });
    }
});

// Resume sending
app.post("/api/sending-status/resume", (req, res) => {
    try {
        db.prepare(`
            UPDATE sending_settings
            SET is_paused = 0
            WHERE id = 1
        `).run();

        res.json({
            success: true,
            message: "Sending resumed."
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Could not resume sending."
        });
    }
});

// ======================================
// GOOGLE GMAIL AUTHENTICATION
// ======================================

// Start Google authentication
app.get("/auth/google", (req, res) => {
    res.redirect(getGoogleAuthUrl());
});

// Google OAuth callback
app.get("/oauth2callback", async (req, res) => {
    try {
        const { code } = req.query;

        if (!code) {
            return res.status(400).send(
                "Authorization code missing."
            );
        }

        const { tokens } = await oauth2Client.getToken(code);

        oauth2Client.setCredentials(tokens);

        fs.writeFileSync(
            path.join(__dirname, "token.json"),
            JSON.stringify(tokens, null, 2)
        );

        res.send("Gmail connected successfully!");

    } catch (error) {
        console.error("Google OAuth error:", error);

        res.status(500).send(
            "Google authentication failed."
        );
    }
});

// ======================================
// SEND TEST EMAIL
// ======================================

app.post("/api/send-bulk", upload.single("resume"), async (req, res) => {
        if (isBulkSending) {
        return res.status(409).json({
            success: false,
            message: "Bulk sending is already in progress."
        });
    }

    isBulkSending = true;
    try {
        if (!req.file) {
    return res.status(400).json({
        success: false,
        message: "Please upload your resume before sending."
    });
}
        const settings = db.prepare(
            "SELECT is_paused FROM sending_settings WHERE id = 1"
        ).get();

        if (settings.is_paused) {
            return res.status(400).json({
                success: false,
                message: "Sending is currently paused."
            });
        }

        const config = db.prepare(
            "SELECT * FROM email_configuration WHERE id = 1"
        ).get();

        if (!config || !config.subject || !config.message) {
            return res.status(400).json({
                success: false,
                message: "Please save email configuration first."
            });
        }

        const pendingRecipients = db.prepare(`
            SELECT id, email
            FROM recipients
            WHERE consent = 1 AND status = 'Pending'
        `).all();

        if (pendingRecipients.length === 0) {
            return res.json({
                success: true,
                message: "No approved pending recipients found."
            });
        }

        const gmail = google.gmail({
            version: "v1",
            auth: oauth2Client
        });

        let sent = 0;
        let failed = 0;

       let firstEmail = true;

for (const recipient of pendingRecipients) {

    if (!firstEmail) {
        await new Promise(resolve =>
            setTimeout(resolve, 5 * 60 * 1000)
        );
    }

    firstEmail = false;

    try {
                const fullMessage = [
                    config.message,
                    "",
                    config.signature || "",
                    config.sender_name || ""
                ].filter(Boolean).join("\n");

               
const encodedSubject = Buffer
    .from(config.subject, "utf8")
    .toString("base64");

const boundary = "resume_boundary_" + Date.now();

const attachment = req.file;

if (!attachment) {
    throw new Error("Please upload your resume.");
}

const encodedBody = Buffer
    .from(fullMessage, "utf8")
    .toString("base64")
    .match(/.{1,76}/g)
    .join("\r\n");

const attachmentData = attachment.buffer
    .toString("base64")
    .match(/.{1,76}/g)
    .join("\r\n");

const safeFilename = attachment.originalname
    .replace(/["\r\n]/g, "_");

const mimeMessage = [
    `To: ${recipient.email}`,
    `Subject: =?UTF-8?B?${encodedSubject}?=`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    encodedBody,
    "",
    `--${boundary}`,
    `Content-Type: ${attachment.mimetype}; name="${safeFilename}"`,
    `Content-Disposition: attachment; filename="${safeFilename}"`,
    "Content-Transfer-Encoding: base64",
    "",
    attachmentData,
    "",
    `--${boundary}--`
].join("\r\n");

const raw = Buffer
    .from(mimeMessage, "utf8")
    .toString("base64url");

                await gmail.users.messages.send({
                    userId: "me",
                    requestBody: { raw }
                });

                db.prepare(`
                    UPDATE recipients
                    SET status = 'Sent'
                    WHERE id = ?
                `).run(recipient.id);

                db.prepare(`
                    INSERT INTO email_history
                    (recipient_email, subject, status)
                    VALUES (?, ?, 'Sent')
                `).run(recipient.email, config.subject);

                sent++;

            } catch (error) {
                console.error(
                    "Failed to send to:",
                    recipient.email,
                    error.message
                );

                db.prepare(`
                    UPDATE recipients
                    SET status = 'Failed'
                    WHERE id = ?
                `).run(recipient.id);

                db.prepare(`
                    INSERT INTO email_history
                    (recipient_email, subject, status)
                    VALUES (?, ?, 'Failed')
                `).run(recipient.email, config.subject);

                failed++;
            }
        }

        res.json({
            success: true,
            message: `Sending completed. Sent: ${sent}, Failed: ${failed}.`
        });

   } catch (error) {
    console.error("Bulk sending error:", error);

    res.status(500).json({
        success: false,
        message: "Bulk sending failed."
    });
} finally {
    isBulkSending = false;
}
});

app.post("/api/send-test", async (req, res) => {
    const email = String(req.body.email || "")
        .trim()
        .toLowerCase();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({
            success: false,
            message: "Enter a valid recipient email."
        });
    }

    let subject = "";

    try {
        const config = db.prepare(`
            SELECT sender_name, subject, message, signature
            FROM email_configuration
            WHERE id = 1
        `).get();

        if (!config || !config.subject || !config.message) {
            return res.status(400).json({
                success: false,
                message: "Please save your email configuration first."
            });
        }

        subject = config.subject;

        if (
            !oauth2Client.credentials.refresh_token &&
            !oauth2Client.credentials.access_token
        ) {
            return res.status(401).json({
                success: false,
                message: "Gmail is not connected. Please reconnect."
            });
        }

        const gmail = google.gmail({
            version: "v1",
            auth: oauth2Client
        });

        const fullMessage = [
            config.message,
            "",
            config.signature || "",
            config.sender_name || ""
        ].filter(Boolean).join("\n");

        const encodedSubject = Buffer
            .from(subject, "utf8")
            .toString("base64");

        const encodedBody = Buffer
            .from(fullMessage, "utf8")
            .toString("base64");

        const mimeMessage = [
            `To: ${email}`,
            `Subject: =?UTF-8?B?${encodedSubject}?=`,
            "MIME-Version: 1.0",
            "Content-Type: text/plain; charset=UTF-8",
            "Content-Transfer-Encoding: base64",
            "",
            encodedBody
        ].join("\r\n");

        const raw = Buffer
            .from(mimeMessage, "utf8")
            .toString("base64url");

        const result = await gmail.users.messages.send({
            userId: "me",
            requestBody: {
                raw
            }
        });

        // Record successful send
        db.prepare(`
            INSERT INTO email_history
            (recipient_email, subject, status)
            VALUES (?, ?, 'Sent')
        `).run(email, subject);

        db.prepare(`
            UPDATE recipients
            SET status = 'Sent'
            WHERE email = ?
        `).run(email);

        res.json({
            success: true,
            message: "Test email sent successfully!",
            messageId: result.data.id
        });

    } catch (error) {
        console.error("Email sending error:", error);

        res.status(500).json({
            success: false,
            message: "Email sending failed. Check backend terminal."
        });
    }
});

// ======================================
// START SERVER
// ======================================

app.listen(PORT, "0.0.0.0", () => {
    console.log(
        `Email Sender Backend running at http://localhost:${PORT}`
    );
});

















