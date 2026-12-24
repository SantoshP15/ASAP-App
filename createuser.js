const mysql = require("mysql2");
const bcrypt = require("bcrypt");

const db = mysql.createPool({
    host: "103.170.114.68",
    port: 15126,
    user: "root",
    password: "untitled09",
    database: "officedb"
});

async function createUser() {

    const username = "jayn34";
    const plainPassword = "Jay@3456";
    const role = "Tally Support Executive";
    const displayName = "Jay Narvankar";

    // Generate hashed password
    const hashedPassword = await bcrypt.hash(plainPassword, 10);

    // Insert into users table
    const sql = `
        INSERT INTO users
        (username, password, role, display_name)
        VALUES (?, ?, ?, ?)
    `;

    db.query(sql, [username, hashedPassword, role, displayName],
        (err, result) => {

            if (err) {
                console.error(err);
                return;
            }

            console.log("User inserted successfully!");
            console.log("User ID:", result.insertId);

            db.end();
        }
    );
}

createUser();