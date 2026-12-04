const express = require("express");
const mysql = require("mysql2");
const cors = require("cors");
const crypto = require("crypto");
const bcrypt = require("bcrypt");

const app = express();
app.use(cors());
app.use(express.json());

const path = require("path");
app.use("/static", express.static(path.join(__dirname, "static")));
app.use("/templates", express.static(path.join(__dirname, "templates")));
app.use(express.static(path.join(__dirname, "templates")));

app.get("/", (req, res) => {
    res.redirect("/login.html");
});

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(password, salt, 64).toString("hex");
    return `scrypt$${salt}$${derived}`;
}


async function verifyPassword(inputPassword, storedPassword) {

    if (!storedPassword) return false;

    // Verify Scrypt passwords
    if (storedPassword.startsWith("scrypt$")) {

        const parts = storedPassword.split("$");

        if (parts.length !== 3) return false;

        const [, salt, storedHex] = parts;

        try {
            const derivedBuf = crypto.scryptSync(
                inputPassword,
                salt,
                64
            );

            const storedBuf = Buffer.from(storedHex, "hex");

            return (
                storedBuf.length === 64 &&
                crypto.timingSafeEqual(derivedBuf, storedBuf)
            );

        } catch (error) {
            console.error("Scrypt verification error:", error.message);
            return false;
        }
    }

    // Verify Bcrypt passwords
    try {
        return await bcrypt.compare(inputPassword, storedPassword);
    } catch (error) {
        console.error("Bcrypt verification error:", error.message);
        return false;
    }
}


function formatDisplayName(username, displayName) {
    if (displayName && displayName.trim()) return displayName.trim();
    const base = username.split(".")[0];
    return base.charAt(0).toUpperCase() + base.slice(1);
}

// 1. Connect to MySQL
const db = mysql.createPool({
    host: "103.170.114.68",
    port: 15126,
    user: "root",          
    password: "untitled09", 
    database: "officedb"
});

function initializeUsersTable(callback) {
    const createUsersTableSql = `
        CREATE TABLE IF NOT EXISTS users (
            id INT AUTO_INCREMENT PRIMARY KEY,
            username VARCHAR(100) NOT NULL UNIQUE,
            email VARCHAR(254) NOT NULL,
            password VARCHAR(255) NOT NULL,
            role VARCHAR(50) NOT NULL DEFAULT 'employee',
            display_name VARCHAR(100) NULL,
            UNIQUE KEY users_email_unique (email)
        )
    `;

    db.query(createUsersTableSql, (createErr) => {
        if (createErr) return callback(createErr);

        db.query("SHOW COLUMNS FROM users LIKE 'email'", (columnErr, columns) => {
            if (columnErr) return callback(columnErr);

            const ensureEmailIndex = () => {
                db.query(
                    "SHOW INDEX FROM users WHERE Column_name = 'email' AND Non_unique = 0",
                    (indexErr, indexes) => {
                        if (indexErr) return callback(indexErr);
                        if (indexes.length > 0) return callback(null);

                        db.query(
                            "ALTER TABLE users ADD UNIQUE KEY users_email_unique (email)",
                            callback
                        );
                    }
                );
            };

            if (columns.length > 0) return ensureEmailIndex();

            db.query("ALTER TABLE users ADD COLUMN email VARCHAR(254) NULL", (alterErr) => {
                if (alterErr) return callback(alterErr);
                ensureEmailIndex();
            });
        });
    });
}

// Login verification against SQL users table
app.post("/api/login", (req, res) => {
    const username = (req.body.username || "").trim();
    const password = typeof req.body.password === "string" ? req.body.password : "";

    if (!username || !password) {
        return res.status(400).json({ error: "Please enter both username and password." });
    }

    const sql = `
        SELECT u.id, u.username, u.password, u.role, u.display_name,
               e.Name AS employee_name
        FROM users u
        LEFT JOIN EmployeeMaster e ON e.UserId = u.id
        WHERE LOWER(u.username) = LOWER(?)
        LIMIT 1
    `;
    db.query(sql, [username], async (err, results) => {
        if (err) return res.status(500).json({ error: "Database error" });
        if (results.length === 0) {
            return res.status(401).json({ error: "Invalid username or password1. Please try again." });
        }

        const user = results[0];
        if (!await verifyPassword(password, user.password)) {
            return res.status(401).json({ error: "Invalid username or password2. Please try again." });
        }

        const role = user.role || (user.username.toLowerCase() === "admin" ? "admin" : "employee");
        const employeeName = typeof user.employee_name === "string" ? user.employee_name.trim() : "";
        const displayName = employeeName || formatDisplayName(user.username, user.display_name);

        res.json({
            success: true,
            username: user.username,
            displayName,
            role
        });
    });
});

// 2. Get attendance records (Admin gets all, employee gets their own)
app.get("/api/attendance", (req, res) => {
    const { name, role } = req.query;

    if (role === "admin") {
        db.query("SELECT * FROM attendance_records ORDER BY id ASC", (err, results) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(results);
        });
    } else {
        db.query("SELECT * FROM attendance_records WHERE LOWER(name) = LOWER(?) ORDER BY id ASC", [name], (err, results) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(results);
        });
    }
});

app.get("/api/employees", (req, res) => {
    const sql = `
        SELECT e.EmployeeCode, e.Name, e.EmailID, e.Designation, e.DOB, e.DOJ, e.MobileNo, e.Age,
               u.username AS Username
        FROM EmployeeMaster e
        LEFT JOIN users u ON e.UserId = u.id
        ORDER BY e.SrNo ASC
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load employee records:", err.message);
            return res.status(500).json({ error: "Unable to load employee records." });
        }

        res.json(results);
    });
});
app.get("/api/clients", (req, res) => {
    db.query("SHOW KEYS FROM ClientMaster WHERE Key_name = 'PRIMARY'", (keyErr, keys) => {
        const pkCol = (!keyErr && keys.length > 0 && keys[0].Column_name) ? keys[0].Column_name : null;
        const pkSelect = pkCol ? `, c.\`${pkCol}\` AS _rowId` : "";
        const sql = `
            SELECT c.*${pkSelect},
                   c.TypeOfClient AS TypeofClient,
                   c.TallyNetId AS TallyNetID
            FROM ClientMaster c
        `;

        db.query(sql, (err, results) => {
            if (err) {
                console.error("Failed to load client records:", err.message);
                return res.status(500).json({ error: "Unable to load client records." });
            }

            res.json(results);
        });
    });
});
app.post("/api/employees", (req, res) => {
    const body = req.body || {};
    const name = typeof body.empName === "string" ? body.empName.trim() : "";
    const employeeCode = typeof body.empCode === "string" ? body.empCode.trim() : "";
    const designation = typeof body.designation === "string" ? body.designation.trim() : "";
    const dob = typeof body.dob === "string" ? body.dob : "";
    const doj = typeof body.doj === "string" ? body.doj : "";
    const mobileNo = typeof body.mobileNo === "string" ? body.mobileNo.trim() : "";
    const age = body.age === "" || body.age === null || body.age === undefined ? null : Number(body.age);
    const isValidDate = (value) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };

    if (!name || name.length > 100) {
        return res.status(400).json({ error: "Name is required and must be 100 characters or fewer." });
    }
    if (!employeeCode || employeeCode.length > 20) {
        return res.status(400).json({ error: "Employee code is required and must be 20 characters or fewer." });
    }
    if (!designation || designation.length > 100) {
        return res.status(400).json({ error: "Designation is required and must be 100 characters or fewer." });
    }
    if (!isValidDate(dob) || !isValidDate(doj)) {
        return res.status(400).json({ error: "Enter valid DOB and DOJ dates." });
    }
    if (!/^\d{10}$/.test(mobileNo)) {
        return res.status(400).json({ error: "Enter a valid 10-digit mobile number." });
    }
    if (age !== null && (!Number.isInteger(age) || age < 18 || age > 100)) {
        return res.status(400).json({ error: "Age must be a whole number between 18 and 100." });
    }

    const sql = `
        INSERT INTO EmployeeMaster (Name, EmployeeCode, Designation, DOB, DOJ, MobileNo, Age)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    db.query(sql, [name, employeeCode, designation, dob, doj, mobileNo, age], (err, result) => {
        if (err && err.code === "ER_DUP_ENTRY") {
            return res.status(409).json({ error: "That employee code already exists." });
        }
        if (err) {
            console.error("Failed to save employee:", err.message);
            return res.status(500).json({ error: "Unable to save employee." });
        }

        res.status(201).json({ id: result.insertId });
    });
});

// ADD NEW CLIENT – INSERT INTO MYSQL
app.post("/api/clients", (req, res) => {

    const body = req.body || {};

    // 1. Get form values
    const companyName = (body.companyName || "").trim();
    const contactNumber = (body.contactNumber || "").trim();
    const serialNumber = (body.serialNumber || "").trim();
    const location = (body.location || "").trim();
    const contactPerson = (body.contactPerson || "").trim();
    const clientType = (body.clientType || "").trim();
    const flavour = (body.flavour || "").trim();
    const tallyNetId = (body.tallyNetId || "").trim();
    const completeAddress = (body.completeAddress || "").trim();
    const createdBy = (body.createdBy || "").trim();
    const status = body.status || "Active";

    // 2. Convert YYYY-MM-DD to DD-MM-YYYY
    function convertDateToDMY(dateValue) {
        if (!dateValue) return null;

        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
            return null;
        }

        const [year, month, day] = dateValue.split("-");

        return `${day}-${month}-${year}`;
    }

    // 3. Get today's date in DMY format
    const today = new Date();

    const createdOn =
        String(today.getDate()).padStart(2, "0") + "-" +
        String(today.getMonth() + 1).padStart(2, "0") + "-" +
        today.getFullYear();

    const tssExpiryDate = convertDateToDMY(body.tssExpiryDate);

    // 4. Validate required fields
    if (!companyName) {
        return res.status(400).json({
            error: "Company name is required."
        });
    }

    if (!contactNumber) {
        return res.status(400).json({
            error: "Contact number is required."
        });
    }

    if (body.tssExpiryDate && !tssExpiryDate) {
        return res.status(400).json({
            error: "Invalid TSS expiry date."
        });
    }

    // 5. INSERT query
    const sql = `
        INSERT INTO ClientMaster (
            CreatedName,
            CreatedOn,
            CompanyName,
            Address,
            Location,
            ContactPerson,
            ContactNo,
            TypeOfClient,
            Flavour,
            SerialNo,
            TallyNetId,
            TSSExpiryDate,
            Status
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    // 6. Values mapped to MySQL columns
    const values = [
        createdBy,
        createdOn,
        companyName,
        completeAddress,
        location,
        contactPerson,
        contactNumber,
        clientType,
        flavour,
        serialNumber,
        tallyNetId,
        tssExpiryDate,
        status
    ];

    // 7. Execute INSERT
    db.query(sql, values, (err, result) => {

        if (err) {
            console.error("Failed to save client:", err.message);

            return res.status(500).json({
                error: err.message
            });
        }

        console.log("Client inserted successfully. ID:", result.insertId);

        res.status(201).json({
            success: true,
            message: "Client added successfully.",
            id: result.insertId
        });

    });

});


// 3. Save Punch-In record
app.post("/api/attendance/in", (req, res) => {
    const { name, location, date, inTime, remarks } = req.body;
    const sql = "INSERT INTO attendance_records (name, location, date, in_time, out_time, remarks) VALUES (?, ?, ?, ?, '--:--', ?)";

    db.query(sql, [name, location, date, inTime, remarks], (err, result) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ id: result.insertId });
    });
});

// 4. Update Punch-Out record
app.put("/api/attendance/out/:id", (req, res) => {
    const { outTime, remarks } = req.body;
    const sql = "UPDATE attendance_records SET out_time = ?, remarks = ? WHERE id = ?";

    db.query(sql, [outTime, remarks, req.params.id], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});
// 6. Update Client details in ClientMaster
app.put("/api/clients/:id", (req, res) => {
    const body = req.body || {};

    const companyName = (body.companyName || "").trim();
    const contactNumber = (body.contactNumber || "").trim();
    const serialNumber = (body.serialNumber || "").trim();
    const location = (body.location || "").trim();
    const contactPerson = (body.contactPerson || "").trim();
    const clientType = (body.clientType || "").trim();
    const flavour = (body.flavour || "").trim();
    const tallyNetId = (body.tallyNetId || "").trim();
    const completeAddress = (body.completeAddress || "").trim();
    const modifiedBy = (body.modifiedBy || "").trim();
    const status = body.status || "Active";

    function convertDateToDMY(dateValue) {
        if (!dateValue) return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return dateValue;
        const [year, month, day] = dateValue.split("-");
        return `${day}-${month}-${year}`;
    }

    if (!companyName) {
        return res.status(400).json({ error: "Company name is required." });
    }
    if (!contactNumber) {
        return res.status(400).json({ error: "Contact number is required." });
    }

    const tssExpiryDate = convertDateToDMY(body.tssExpiryDate);

    // Current date in DD-MM-YYYY format (matching CreatedOn)
    const today = new Date();
    const modifiedOn =
        String(today.getDate()).padStart(2, "0") + "-" +
        String(today.getMonth() + 1).padStart(2, "0") + "-" +
        today.getFullYear();

    db.query("SHOW COLUMNS FROM ClientMaster", (colErr, columns) => {
        if (colErr) {
            console.error("Failed to inspect ClientMaster columns:", colErr.message);
            return res.status(500).json({ error: colErr.message });
        }

        const pkColObj = columns.find((c) => c.Key === "PRI");
        const pkColumn = pkColObj ? pkColObj.Field : null;

        const modUserColObj = columns.find((c) =>
            ["modifiedname", "modifiedby", "modifieduser", "updatedby"].includes(c.Field.toLowerCase())
        );
        const modDateColObj = columns.find((c) =>
            ["modifiedon", "modifieddate", "updatedon", "updatedat"].includes(c.Field.toLowerCase())
        );

        const modUserCol = modUserColObj ? modUserColObj.Field : "ModifiedName";
        const modDateCol = modDateColObj ? modDateColObj.Field : "ModifiedOn";

        const alterParts = [];
        if (!modUserColObj) alterParts.push("ADD COLUMN `ModifiedName` VARCHAR(100) NULL");
        if (!modDateColObj) alterParts.push("ADD COLUMN `ModifiedOn` VARCHAR(20) NULL");

        const runUpdate = () => {
            const hasId = req.params.id && req.params.id !== "no-id";
            let whereClause = "WHERE CompanyName <=> ? AND ContactNo <=> ? LIMIT 1";
            let whereValues = [
                body.origCompanyName || companyName,
                body.origContactNo || contactNumber
            ];

            if (pkColumn && hasId) {
                whereClause = `WHERE \`${pkColumn}\` = ?`;
                whereValues = [req.params.id];
            }

            const sql = `
                UPDATE ClientMaster
                SET CompanyName = ?,
                    Address = ?,
                    Location = ?,
                    ContactPerson = ?,
                    ContactNo = ?,
                    TypeOfClient = ?,
                    Flavour = ?,
                    SerialNo = ?,
                    TallyNetId = ?,
                    TSSExpiryDate = ?,
                    Status = ?,
                    \`${modUserCol}\` = ?,
                    \`${modDateCol}\` = ?
                ${whereClause}
            `;

            const queryValues = [
                companyName,
                completeAddress,
                location,
                contactPerson,
                contactNumber,
                clientType,
                flavour,
                serialNumber,
                tallyNetId,
                tssExpiryDate,
                status,
                modifiedBy || null,
                modifiedOn,
                ...whereValues
            ];

            db.query(sql, queryValues, (err, result) => {
                if (err) {
                    console.error("Failed to update client:", err.message);
                    return res.status(500).json({ error: err.message });
                }
                if (result.affectedRows === 0) {
                    return res.status(404).json({ error: "Client record not found." });
                }
                res.json({ success: true });
            });
        };

        if (alterParts.length > 0) {
            db.query(`ALTER TABLE ClientMaster ${alterParts.join(", ")}`, (alterErr) => {
                if (alterErr) {
                    console.error("Failed to add modified columns:", alterErr.message);
                    return res.status(500).json({ error: alterErr.message });
                }
                runUpdate();
            });
        } else {
            runUpdate();
        }
    });
});

// 5. Update Employee details in EmployeeMaster (EmployeeCode stays locked)
app.put("/api/employees/:code", (req, res) => {
    const body = req.body || {};
    const empName = typeof body.empName === "string" ? body.empName.trim() : "";
    const emailId = typeof body.emailId === "string" && body.emailId.trim() ? body.emailId.trim() : null;
    const designation = typeof body.designation === "string" ? body.designation.trim() : "";
    const doj = typeof body.doj === "string" ? body.doj : "";
    const dob = typeof body.dob === "string" ? body.dob : "";
    const mobileNo = typeof body.mobileNo === "string" ? body.mobileNo.trim() : "";
    const age = body.age === "" || body.age === null || body.age === undefined ? null : Number(body.age);

    const sql = `
        UPDATE EmployeeMaster
        SET Name = ?, EmailID = ?, Designation = ?, DOJ = ?, DOB = ?, MobileNo = ?, Age = ?
        WHERE EmployeeCode = ?
    `;

    db.query(sql, [empName, emailId, designation, doj, dob, mobileNo, age, req.params.code], (err, result) => {
        if (err) {
            console.error("Failed to update employee:", err.message);
            return res.status(500).json({ error: err.message });
        }
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: "Employee not found." });
        }
        res.json({ success: true });
    });
});

// Verify Current Password & Update to New Password
app.put("/api/employees/:code/password", (req, res) => {
    const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

    if (!currentPassword) {
        return res.status(400).json({ error: "Please enter your current password." });
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
        return res.status(400).json({ error: "New password must be between 8 and 128 characters." });
    }

    const lookupSql = `
        SELECT e.UserId, u.password
        FROM EmployeeMaster e
        LEFT JOIN users u ON e.UserId = u.id
        WHERE e.EmployeeCode = ?
        LIMIT 1
    `;

    db.query(lookupSql, [req.params.code], async (err, rows) => {
        if (err) {
            console.error("Error looking up user credentials:", err.message);
            return res.status(500).json({ error: "Database error." });
        }
        if (rows.length === 0) {
            return res.status(404).json({ error: "Employee not found." });
        }
        if (!rows[0].UserId || !rows[0].password) {
            return res.status(400).json({ error: "This employee has not created login credentials yet." });
        }

        const isCurrentValid = await verifyPassword(currentPassword, rows[0].password);
        if (!isCurrentValid) {
            return res.status(401).json({ error: "Current password is incorrect." });
        }

        const hashedNewPassword = hashPassword(newPassword);
        db.query(
            "UPDATE users SET password = ? WHERE id = ?",
            [hashedNewPassword, rows[0].UserId],
            (updateErr) => {
                if (updateErr) {
                    console.error("Error updating password:", updateErr.message);
                    return res.status(500).json({ error: "Unable to update password." });
                }
                res.json({ success: true });
            }
        );
    });
});

app.post("/api/register", (req, res) => {
    const body = req.body || {};
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const hasEmployeeId = body.employeeId !== undefined && body.employeeId !== null && body.employeeId !== "";
    const employeeId = hasEmployeeId ? Number(body.employeeId) : null;

    if (username.length < 3 || username.length > 100) {
        return res.status(400).json({ error: "Username must be between 3 and 100 characters." });
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
    }
    if (password.length < 8 || password.length > 128) {
        return res.status(400).json({ error: "Password must be between 8 and 128 characters." });
    }
    if (hasEmployeeId && (!Number.isSafeInteger(employeeId) || employeeId < 1)) {
        return res.status(400).json({ error: "Invalid employee reference." });
    }
    if (hasEmployeeId && email.length > 150) {
        return res.status(400).json({ error: "Email must be 150 characters or fewer for an employee account." });
    }

    const hashedPassword = hashPassword(password);
    const sql = "INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, 'employee')";
    const respondToInsert = (err, result) => {
        if (err && err.code === "ER_DUP_ENTRY") {
            return res.status(409).json({ error: "That username or email is already registered." });
        }
        if (err) {
            console.error("Registration database error:", err.message);
            return res.status(500).json({ error: "Unable to create your account right now." });
        }
        res.status(201).json({ success: true, id: result.insertId });
    };

    if (!hasEmployeeId) {
        db.query(sql, [username, email, hashedPassword], respondToInsert);
        return;
    }

    db.getConnection((connectionErr, connection) => {
        if (connectionErr) {
            console.error("Registration database connection error:", connectionErr.message);
            return res.status(500).json({ error: "Unable to create your account right now." });
        }

        connection.beginTransaction((transactionErr) => {
            if (transactionErr) {
                connection.destroy();
                console.error("Unable to start registration transaction:", transactionErr.message);
                return res.status(500).json({ error: "Unable to create your account right now." });
            }

            const rollback = (status, message, err) => {
                if (err) console.error("Employee credential transaction failed:", err.message);
                connection.rollback((rollbackErr) => {
                    if (rollbackErr) {
                        console.error("Unable to roll back employee credential transaction:", rollbackErr.message);
                        connection.destroy();
                        return res.status(500).json({ error: "Unable to create your account right now." });
                    }
                    connection.release();
                    res.status(status).json({ error: message });
                });
            };

            connection.query(
                "SELECT UserId FROM EmployeeMaster WHERE SrNo = ? FOR UPDATE",
                [employeeId],
                (employeeErr, employees) => {
                    if (employeeErr) {
                        return rollback(500, "Unable to create your account right now.", employeeErr);
                    }
                    if (employees.length === 0) {
                        return rollback(404, "Employee record not found.");
                    }
                    if (employees[0].UserId !== null) {
                        return rollback(409, "This employee already has login credentials.");
                    }

                    connection.query(sql, [username, email, hashedPassword], (insertErr, result) => {
                        if (insertErr) {
                            const duplicate = insertErr.code === "ER_DUP_ENTRY";
                            return rollback(
                                duplicate ? 409 : 500,
                                duplicate
                                    ? "That username or email is already registered."
                                    : "Unable to create your account right now.",
                                insertErr
                            );
                        }

                        connection.query(
                            "UPDATE EmployeeMaster SET UserId = ?, EmailID = ? WHERE SrNo = ? AND UserId IS NULL",
                            [result.insertId, email, employeeId],
                            (updateErr, updateResult) => {
                                if (updateErr) {
                                    return rollback(500, "Unable to link credentials to the employee.", updateErr);
                                }
                                if (updateResult.affectedRows !== 1) {
                                    return rollback(409, "This employee already has login credentials.");
                                }

                                connection.commit((commitErr) => {
                                    if (commitErr) {
                                        console.error("Unable to commit employee credential transaction:", commitErr.message);
                                        connection.destroy();
                                        return res.status(500).json({ error: "Unable to create your account right now." });
                                    }
                                    connection.release();
                                    res.status(201).json({ success: true, id: result.insertId });
                                });
                            }
                        );
                    });
                }
            );
        });
    });
});



db.getConnection((connectionErr, connection) => {
    if (connectionErr) {
        console.error("MySQL connection failed:", connectionErr.message);
        return;
    }
    connection.release();

    console.log("Connected to MySQL database!");
    initializeUsersTable((schemaErr) => {
        if (schemaErr) {
            console.error("Failed to initialize users table:", schemaErr.message);
            return db.end();
        }

        app.listen(3000, () => {
            console.log("Server running on http://localhost:3000");
        });
    });
});
