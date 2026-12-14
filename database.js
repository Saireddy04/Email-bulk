
const Database = require("better-sqlite3");
const path = require("path");

// Create database file
const db = new Database(
    path.join(__dirname, "email_sender.db")
);

// Create recipients table
db.exec(`
    CREATE TABLE IF NOT EXISTS recipients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        status TEXT DEFAULT 'Pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
`);

// Add consent tracking to existing recipients table
const recipientColumns = db.prepare(
    "PRAGMA table_info(recipients)"
).all();

if (!recipientColumns.some(column => column.name === "consent")) {
    db.exec(`
        ALTER TABLE recipients
        ADD COLUMN consent INTEGER NOT NULL DEFAULT 0
    `);
}

// Create email history table
db.exec(`
    CREATE TABLE IF NOT EXISTS email_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient_email TEXT NOT NULL,
        subject TEXT,
        status TEXT DEFAULT 'Pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
`);

// Create email configuration table
db.exec(`
    CREATE TABLE IF NOT EXISTS email_configuration (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        sender_name TEXT,
        subject TEXT,
        message TEXT,
        signature TEXT
    );
`);

// Sending control settings
db.exec(`
    CREATE TABLE IF NOT EXISTS sending_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        is_paused INTEGER DEFAULT 0
    );

    INSERT OR IGNORE INTO sending_settings (id, is_paused)
    VALUES (1, 0);
`);

console.log("Database connected successfully!");

module.exports = db;
