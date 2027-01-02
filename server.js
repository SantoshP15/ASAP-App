const express = require("express");
const mysql = require("mysql2");
const cors = require("cors");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const port = process.env.PORT || 5000;
const https = require("https");
const fs = require("fs");


const requiredDbConfig = ["DB_HOST", "DB_USER", "DB_PASSWORD", "DB_NAME"];
const missingDbConfig = requiredDbConfig.filter(
    (key) => !process.env[key] || !process.env[key].trim()
);
if (missingDbConfig.length > 0) {
    throw new Error(
        `Missing database configuration: ${missingDbConfig.join(", ")}. ` +
        "Create an .env file from .env.example and set the MySQL credentials."
    );
}
const app = express();

app.use(cors());
app.use(express.json());

const session = require("express-session");
const MySQLStore = require("express-mysql-session")(session);

const sessionStore = new MySQLStore({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    connectTimeout: 20000,

    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,

    clearExpired: true,
    checkExpirationInterval: 15 * 60 * 1000,
    expiration: 24 * 60 * 60 * 1000
});

sessionStore.on("error", (error) => {
    console.error("MySQL Session Store Error:", {
        message: error.message,
        code: error.code
    });
});

app.use(session({
    key: "asap.sid",
    secret: process.env.SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 24 * 60 * 60 * 1000
    }
}));

// WEBSITE MAINTENANCE MODE
app.use((req, res, next) => {

    const maintenanceMode = process.env.MAINTENANCE_MODE === "true";

    if (!maintenanceMode) {
        return next();
    }

    // Allow maintenance page
    if (req.path === "/maintenance.html") {
        return next();
    }

    // Redirect everything else
    return res.redirect("/maintenance.html");

});
app.use(express.static("public"));
app.use("/static", express.static(path.join(__dirname, "static")));
//  app.get(["/login.html", "/templates/login.html"], (req, res) => {
//     res.redirect("/login4.html");
// });

app.get("/manifest.json", (req, res) => {
    res.sendFile(path.join(__dirname, "manifest.json"));
});

app.use("/templates", express.static(path.join(__dirname, "templates")));
app.use(express.static(path.join(__dirname, "templates")));

app.get("/", (req, res) => {
    res.redirect("/login4.html");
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
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    connectTimeout: 20000,

    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,

    dateStrings: true
});

db.on("error", (error) => {
    console.error("Main MySQL Pool Error:", error.message);
});

const promiseDB = db.promise();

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

function initializeAttendanceTable(callback) {
    const createAttendanceTableSql = `
        CREATE TABLE IF NOT EXISTS attendance_records (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(100) NOT NULL,
            location VARCHAR(255) NOT NULL,
            date DATE NOT NULL,
            in_time VARCHAR(10) NOT NULL,
            out_time VARCHAR(10) NOT NULL DEFAULT '--:--',
            remarks TEXT NULL
        )
    `;

    db.query(createAttendanceTableSql, callback);
}

function requireEmployeeManager(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({
            error: "Please log in first."
        });
    }

    const sql = `
        SELECT isEmployeeManager
        FROM users
        WHERE id = ?
        LIMIT 1
    `;

    db.query(sql, [req.session.userId], (err, results) => {
        if (err) {
            console.error("Permission error:", err);
            return res.status(500).json({
                error: "Permission check failed."
            });
        }

        if (
            results.length === 0 ||
            Number(results[0].isEmployeeManager) !== 1
        ) {
            return res.status(403).json({
                error: "You don't have permission to manage employees."
            });
        }

        next();
    });
}

function requireCloudManager(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({
            error: "Please log in first."
        });
    }

    db.query(
        "SELECT isCloudManager FROM users WHERE id = ? LIMIT 1",
        [req.session.userId],
        (err, results) => {
            if (err) {
                console.error("Cloud permission error:", err.message);
                return res.status(500).json({
                    error: "Permission check failed."
                });
            }

            if (results.length === 0 || Number(results[0].isCloudManager) !== 1) {
                return res.status(403).json({
                    error: "You don't have permission to manage Cloud Master."
                });
            }

            next();
        }
    );
}

function requireProjectManager(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({
            error: "Please log in first."
        });
    }

    db.query(
        "SELECT isProjectManager FROM users WHERE id = ? LIMIT 1",
        [req.session.userId],
        (err, results) => {
            if (err) {
                console.error("Project permission error:", err.message);
                return res.status(500).json({
                    error: "Permission check failed."
                });
            }

            if (results.length === 0 || Number(results[0].isProjectManager) !== 1) {
                return res.status(403).json({
                    error: "You don't have permission to manage projects."
                });
            }

            next();
        }
    );
}

function requireAMCManager(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({
            error: "Please log in first."
        });
    }

    db.query(
        "SELECT isAMCManager FROM users WHERE id = ? LIMIT 1",
        [req.session.userId],
        (err, results) => {
            if (err) {
                console.error("AMC permission error:", err.message);
                return res.status(500).json({
                    error: "Permission check failed."
                });
            }

            if (results.length === 0 || Number(results[0].isAMCManager) !== 1) {
                return res.status(403).json({
                    error: "You don't have permission to manage AMC records."
                });
            }

            next();
        }
    );
}

function requireClientManager(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({
            error: "Please log in first."
        });
    }

    db.query(
        "SELECT isClientManager FROM users WHERE id = ? LIMIT 1",
        [req.session.userId],
        (err, results) => {
            if (err) {
                console.error("Client permission error:", err.message);
                return res.status(500).json({
                    error: "Permission check failed."
                });
            }

            if (results.length === 0 || Number(results[0].isClientManager) !== 1) {
                return res.status(403).json({
                    error: "You don't have permission to manage clients."
                });
            }

            next();
        }
    );
}

app.get("/api/employee-leave-summary", (req, res) => {

    const employeeName = req.query.employeeName;

    if (!employeeName) {
        return res.status(400).json({
            error: "Employee name is required"
        });
    }

    const query = `
        SELECT fn_EmployeeLeaveSummary(?) AS LeaveSummary
    `;

    db.query(query, [employeeName], (err, results) => {

        if (err) {
            console.error("Employee Leave Summary SQL Error:", err);

            return res.status(500).json({
                error: err.message
            });
        }

        try {
            let summary = results[0].LeaveSummary;

            if (typeof summary === "string") {
                summary = JSON.parse(summary);
            }

            res.json(summary);

        } catch (error) {
            console.error("Leave summary parsing error:", error);

            res.status(500).json({
                error: "Invalid leave summary response"
            });
        }
    });
});

// ==============================Login verification against SQL users table

app.post("/api/login", (req, res) => {
    const username = (req.body.username || "").trim();
    const password = typeof req.body.password === "string" ? req.body.password : "";

    if (!username || !password) {
        return res.status(400).json({
            error: "Please enter both username and password."
        });
    }

    const sql = `
        SELECT
            u.id,
            u.username,
            u.password,
            u.role,
            u.isGrantLeave,
            u.isEmployeeManager,
            u.isCloudManager,
            u.isProjectManager,
            u.isAMCManager,
            u.isClientManager,
            u.display_name,
            e.Name AS employee_name,
            e.EmailID AS employee_email
        FROM users u
        LEFT JOIN employeemaster e ON e.UserId = u.id
        WHERE LOWER(u.username) = LOWER(?)
        LIMIT 1
    `;

    db.query(sql, [username], async (err, results) => {
        if (err) {
            console.error("Login database error:", err);
            return res.status(500).json({ error: "Database error" });
        }

        if (results.length === 0) {
            return res.status(401).json({
                error: "Invalid username or password. Please try again."
            });
        }

        const user = results[0];

        if (!await verifyPassword(password, user.password)) {
            return res.status(401).json({
                error: "Invalid username or password. Please try again."
            });
        }

        const role = user.role ||
            (user.username.toLowerCase() === "admin" ? "admin" : "employee");

        const employeeName = typeof user.employee_name === "string"
            ? user.employee_name.trim()
            : "";

        const displayName = employeeName ||
            formatDisplayName(user.username, user.display_name);

        console.log("Employee email fetched:", user.employee_email);
        console.log("Leave permission:", user.isGrantLeave);
        console.log("Employee Manager:", user.isEmployeeManager);
        console.log("Project Manager:", user.isProjectManager);
        console.log("Cloud Manager:", user.isCloudManager);

        req.session.userId = user.id;

        req.session.save((err) => {
            if (err) {
                console.error("Session error:", err);
                return res.status(500).json({
                    error: "Unable to create login session."
                });
            }

            res.json({
                success: true,
                username: user.username,
                employee_name: employeeName,
                display_name: displayName,
                employee_email: user.employee_email || "",
                role: role,
                isGrantLeave: Number(user.isGrantLeave) || 0,
                isEmployeeManager: Number(user.isEmployeeManager) || 0,
                isCloudManager: Number(user.isCloudManager) || 0,
                isProjectManager: Number(user.isProjectManager) || 0,
                isAMCManager: Number(user.isAMCManager) || 0,
                isClientManager: Number(user.isClientManager) || 0
            });
        });
    });
});

// ==============================Get attendance records (Admin gets all, employee gets their own)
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

app.get("/api/servicereports", (req, res) => {
    const sql = `
        SELECT
        s.id AS id,
        CONCAT(s.Prefix, '-', s.id) AS ServiceReportID,
        s.ServiceReportNo,
        s.ReportDate,
        s.TallyExecutive,
        s.ClientName,
        s.ContactPerson,
        s.Duration,
        s.TypeOfWork,
        s.Designation,
        s.Description,
        s.TypeOfClient,
        COALESCE(p.\`Client Name\`, a.Client_Name) AS Client_Name,
        CASE
            WHEN p.ID IS NOT NULL
                THEN CONCAT(p.Prefix, '-', p.ID)
            WHEN a.Sr_No IS NOT NULL
                THEN CONCAT(a.Prefix, '-', a.Sr_No)
            ELSE NULL
        END AS Project_No,

        s.EmailTo,
        s.EmailCc

    FROM ServiceReportMaster s

    LEFT JOIN ProjectMaster p
        ON TRIM(s.ClientName) = TRIM(p.\`Client Name\`)
        AND CONCAT(p.Prefix, '-', p.ID) = s.TypeOfClient

    LEFT JOIN AMCMaster a
        ON TRIM(s.ClientName) = TRIM(a.Client_Name)
        AND CONCAT(a.Prefix, '-', a.Sr_No) = s.TypeOfClient

    ORDER BY s.id ASC;
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load service reports:", err);
            return res.status(500).json({
                error: "Unable to load service reports."
            });
        }

        res.json(results);
    });
});

app.get("/api/clients", (req, res) => {
    const sql = `
        SELECT
            c.id AS _rowId,
            c.id AS id,
            c.\`Created Name\` AS CreatedName,
            c.\`Created On\` AS CreatedOn,
            c.\`Modified By\` AS ModifiedBy,
            c.\`Modified On\` AS ModifiedOn,
            c.\`Company Name\` AS CompanyName,
            c.\`Address\` AS Address,
            c.\`Location\` AS Location,
            c.\`Contact Person\` AS ContactPerson,
            c.\`Contact No. 1\` AS ContactNo1,
            c.\`Contact No. 2\` AS ContactNo2,
            c.\`Type of Client\` AS TypeofClient,
            c.\`Flavour\` AS Flavour,
            c.\`Serial No.\` AS SerialNo,
            c.\`Tally Net Id\` AS TallyNetID,
            c.\`TSS Expiry Date\` AS TSSExpiryDate,
            c.\`ASAP Executive\` AS ASAPExecutive,
            c.\`Status\` AS Status
        FROM ClientMaster c
        ORDER BY c.id DESC
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load client records:", err.message);
            return res.status(500).json({ error: "Unable to load client records." });
        }
        res.json(results);
    });
});

app.get("/api/amcmasters", (req, res) => {
    const sql = `
        SELECT
            p.\`Sr_No\` AS id,
            p.\`Client_Name\` AS ClientName,
            p.\`AMC_Start_Date\` AS AMCStartDate,
            p.\`AMC_End_Date\` AS AMCEndDate,
            p.\`AMC_Partner_Name\` AS AMCPartner,
            p.\`LineOfBussiness\` as LineOfBussiness,
            p.\`Tally_Executive_Name\` AS TallyExecutive,
            p.\`Sales_Team_Person\` AS SalesPerson,
            p.\`Features\` AS Features,
            p.\`Support_Type\` AS SupportType,
            p.\`Location\` AS Location,
            p.\`Contact_Person_Name\` AS ContactPerson,
            p.\`Contact_Number_1\` AS ContactNumber,
            p.\`Contact_Number_2\` AS ContactNumber2,
            p.\`Contact_Number_3\` AS ContactNumber3,
            p.\`AMC_TDL_Attach\` AS AMCTDLAttachment,
            p.\`Remark\` AS Remark,
            p.\`Days_Remaining\` AS DaysRemaining,
            p.\`AMC_Status\` AS AMCStatus,
            p.\`Renewal_Action\` AS RenewalAction,
            p.\`Expiry_Month\` AS ExpiryMonth,
            p.\`Date_Check\` AS DateCheck
        FROM AMCMaster p
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load project records:", err.message);
            return res.status(500).json({ error: "Unable to load project records." });
        }
        res.json(results);
    });
});

app.get("/api/projects", (req, res) => {
    const sql = `
    SELECT
        p.\`ID\` AS id,
        CONCAT(P.Prefix, '-', p.id) AS ProjectIdentity,
        p.\`Prefix\` AS Prefix,
        p.\`Client Name\` AS ClientName,
        p.\`Client POC\` AS ClientPOC,
        p.\`Client EmailId\` AS ClientEmailId,
        p.\`Client ContactNo\` AS ClientContactNo,
        p.\`ASAP POC\` AS ASAPPOC,
        p.\`Start Date\` AS StartDate,
        p.\`End Date\` AS EndDate,
        p.\`Line of Business\` AS LineOfBusiness
    FROM ProjectMaster p
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load project records:", err.message);
            return res.status(500).json({ error: "Unable to load project records." });
        }
        res.json(results);
    });
});

app.get("/api/database", (req, res) => {
    const sql = `
        SELECT
        d.id,
        CONCAT(d.Prefix, '-', d.id) AS DatabaseID,
        d.CompanyName AS CompanyName,
        d.DatabaseName AS DatabaseName,
        d.Password,
        d.Createdon,
        d.Createdby AS CreatedBy,
        d.Username AS Username,
        d.ModifiedBy,
        d.Modifiedon
        FROM DatabaseMaster d
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load darabase credentials:", err.message);
            return res.status(500).json({ error: "Unable to load database credentials." });
        }
        res.json(results);
    });
});

app.get("/api/scope", (req, res) => {
    const sql = `
    SELECT
        w.id AS _rowId,
        w.id AS id,
        w.\`Client_Name\` AS ClientName,
        w.\`Report_Dashboard\` AS Report,
        w.\`Client_POC\` AS \`Client POC\`,
        w.\`Created_By\` AS CreatedName,
        w.\`Created_On\` AS CreatedOn,
        w.\`Sign_Off_Date\` AS SignOffDate,
        w.\`Project_Identity\` as ProjectIdentity,
        w.\`Time_Line\` as TimeLine,
        w.\`Max_Screens\` as MaxScreens,
        w.\`Share_With\` as ShareWith,
        w.\`No_Of_Refresh\` as NoOfRefresh,
        w.\`Refresh_Time\`as RefreshTime,
        w.\`Created_By\` as CreatedBy,
        w.\`Created_On\` as CreatedOn,
        w.\`Sign_Off_By\` as SignOffBy,
        w.\`Sign_Off_Date\` as SignOffDate

    FROM WorkScopeMaster w
    LEFT JOIN ProjectMaster p
        ON w.\`Project_Identity\` = CONCAT(p.Prefix, '-', p.ID)
    ORDER BY w.id DESC
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load work scope records:", err.message);
            return res.status(500).json({ error: "Unable to load work scope records." });
        }
        res.json(results);
    });
});

app.get("/api/getleave", (req, res) => {

    const loggedInUser = (req.query.name || "").trim();
    const loggedInRole = (req.query.role || "").trim().toLowerCase();

    if (!loggedInUser || !loggedInRole) {
        return res.status(400).json({
            error: "User name and role are required."
        });
    }

    let sql = `
        SELECT
            CONCAT(l.Prefix, '-', l.id) AS LeaveCode,
            l.\`Name\` AS Name,
            l.\`Email\` AS Email,
            l.\`ApplicationDate\` AS ApplicationDate,
            l.\`FromDate\` AS FromDate,
            l.\`ToDate\` AS ToDate,
            l.\`Status\` AS Status,
            l.\`Approved_By\` AS ApprovedBy,
            l.\`LeaveType\` AS LeaveType,
            l.\`Leave_Category\` AS LeaveCategory,
            l.\`Reason\` AS Reason,
            l.\`Rejection_Reason\` AS RejectionReason
        FROM LeaveApplications l
    `;

    const params = [];

    // Admin can see all employees' leaves
    if (loggedInRole !== "admin") {
        sql += ` WHERE LOWER(TRIM(l.Name)) = LOWER(TRIM(?))`;
        params.push(loggedInUser);
    }

    sql += ` ORDER BY l.ApplicationDate DESC`;

    db.query(sql, params, (err, results) => {
        if (err) {
            console.error("Failed to load leave applications:", err.message);
            return res.status(500).json({
                error: "Unable to load leave application records."
            });
        }

        res.json(results);
    });
});

app.get("/api/getexpenses", (req, res) => {

    const { name, role } = req.query;

    let sql = `
        SELECT
            e.id as id,
            CONCAT(e.Prefix, '-', e.id) AS ExpenseCode,
            e.Name AS Name,
            e.Date AS Date,
            e.Company_Name AS CompanyName,
            e.Expense_Type AS ExpenseType,
            e.Expense_Amount AS ExpenseAmount,
            e.Expense_Towards AS ExpenseTowards
        FROM ExpenseMaster e
    `;

    const values = [];

    // Admin can view all expenses
    if (role && role.toLowerCase() !== "admin") {
        sql += ` WHERE LOWER(TRIM(e.Name)) = LOWER(TRIM(?))`;
        values.push(name);
    } else if (!role || role.toLowerCase() !== "admin") {
        return res.status(400).json({
            error: "Employee name and role are required."
        });
    }

    sql += ` ORDER BY e.id ASC`;

    console.log("Fetching expenses for:", name, "with role:", role);

    db.query(sql, values, (err, results) => {

        if (err) {
            console.error("Failed to load expense records:", err.message);

            return res.status(500).json({
                error: "Unable to load expense records."
            });
        }

        res.json(results);
    });
});

app.get("/api/client-locations", (req, res) => {
    const sql = `
        SELECT DISTINCT
            TRIM(cm.\`Company Name\`) AS location,
            CONCAT(pm.Prefix, '-', pm.ID) AS projectNo
        FROM ClientMaster cm
        LEFT JOIN ProjectMaster pm
            ON TRIM(cm.\`Company Name\`) = TRIM(pm.\`Client Name\`)
        WHERE cm.\`Company Name\` IS NOT NULL
          AND TRIM(cm.\`Company Name\`) <> ''
        ORDER BY location, projectNo
    `;

    db.query(sql, (err, results) => {
        if (err) {
            console.error("Failed to load client locations:", err.message);
            return res.status(500).json({
                error: "Unable to load client locations."
            });
        }

        res.json(results);
    });
});

app.get("/api/clientlocationsscope", (req, res) => {

    const sql = `
        SELECT
            TRIM(cm.\`Company Name\`) AS location,
            CONCAT(pm.Prefix,'-', pm.ID) AS projectNo,
            'Project' AS idType
        FROM ClientMaster cm
        INNER JOIN ProjectMaster pm
            ON TRIM(cm.\`Company Name\`) = TRIM(pm.\`Client Name\`)

        WHERE cm.\`Company Name\` IS NOT NULL
          AND TRIM(cm.\`Company Name\`) <> ''

        UNION ALL

        SELECT
            TRIM(cm.\`Company Name\`) AS location,
            CONCAT(am.Prefix,'-', am.Sr_No) AS projectNo,
            'AMC' AS idType
        FROM ClientMaster cm
        INNER JOIN AMCMaster am
            ON TRIM(cm.\`Company Name\`) = TRIM(am.Client_Name)

        WHERE cm.\`Company Name\` IS NOT NULL
          AND TRIM(cm.\`Company Name\`) <> ''

        ORDER BY location, projectNo
    `;

    db.query(sql, (err, results) => {

        if (err) {
            console.error("Failed to load client locations:", err.message);

            return res.status(500).json({
                error: "Unable to load client locations."
            });
        }

        res.json(results);
    });
});

//  ADD NEW EMPLOYEE – INSERT INTO MYSQL
app.post("/api/employees", requireEmployeeManager, (req, res) => {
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
app.post("/api/clients", requireClientManager, (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const companyName = clean(body.companyName);
    const contactNumber = clean(body.contactNumber);
    const contactNo2 = clean(body.contactNo2) || null;
    const serialNumber = clean(body.serialNumber) || null;
    const location = clean(body.location) || null;
    const contactPerson = clean(body.contactPerson) || null;
    const clientType = clean(body.clientType) || null;
    const flavour = clean(body.flavour) || null;
    const tallyNetId = clean(body.tallyNetId) || null;
    const completeAddress = clean(body.completeAddress) || null;
    const createdBy = clean(body.createdBy) || null;
    const asapExecutive = clean(body.asapExecutive) || null;
    const status = clean(body.status) || "Active";
    const tssExpiryDate = clean(body.tssExpiryDate) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    const today = new Date();
    const createdOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    if (!companyName) return res.status(400).json({ error: "Company name is required." });
    if (!contactNumber) return res.status(400).json({ error: "Contact number is required." });
    if (!isValidDate(tssExpiryDate)) return res.status(400).json({ error: "Invalid TSS expiry date. Use YYYY-MM-DD." });

    const sql = `
        INSERT INTO ClientMaster (
            \`Created Name\`,
            \`Created On\`,
            \`Modified By\`,
            \`Modified On\`,
            \`Company Name\`,
            \`Address\`,
            \`Location\`,
            \`Contact Person\`,
            \`Contact No. 1\`,
            \`Contact No. 2\`,
            \`Type of Client\`,
            \`Flavour\`,
            \`Serial No.\`,
            \`Tally Net Id\`,
            \`TSS Expiry Date\`,
            \`ASAP Executive\`,
            \`Status\`
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const values = [
        createdBy, createdOn, null, null, companyName, completeAddress,
        location, contactPerson, contactNumber, contactNo2, clientType,
        flavour, serialNumber, tallyNetId, tssExpiryDate, asapExecutive, status
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to save client:", err.message);
            return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ success: true, message: "Client added successfully.", id: result.insertId });
    });
});

// ADD NEW PROJECT – INSERT INTO MYSQL
app.post("/api/projects", requireProjectManager, (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const clientName = clean(body.clientName);
    const StartDate = clean(body.StartDate);
    const EndDate = clean(body.EndDate) || null;
    const clientPOC = clean(body.clientPOC) || null;
    const contactNumber = clean(body.contactNumber) || null;
    const clientemailid = clean(body.clientemailid) || null;
    const asapPOC = clean(body.asapPOC) || null;
    const lineofbusiness = clean(body.lineofbusiness) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    // const today = new Date();
    // const createdOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    if (!clientName) return res.status(400).json({ error: "Client name is required." });
    if (!StartDate) return res.status(400).json({ error: " AMC start date is required." });
    if (!isValidDate(EndDate)) return res.status(400).json({ error: "Invalid AMC end date. Use YYYY-MM-DD." });

    const sql = `
    INSERT INTO ProjectMaster (
        \`Prefix\`,
        \`Client Name\`,
        \`Client POC\`,
        \`Client EmailId\`,
        \`Client ContactNo\`,
        \`ASAP POC\`,
        \`Start Date\`,
        \`End Date\`,
        \`Line of Business\`
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const values = [
        'PROJ', clientName,clientPOC,clientemailid,contactNumber, asapPOC,StartDate, EndDate,   
        lineofbusiness
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to save project:", err.message);
            return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ success: true, message: "Project added successfully.", id: result.insertId });
    });
});

// ADD NEW AMC DETAILS – INSERT INTO MYSQL
app.post("/api/amcmasters", requireAMCManager, (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const clientName = clean(body.clientName);
    const amcStartDate = clean(body.amcStartDate);
    const amcEndDate = clean(body.amcEndDate) || null;
    const amcPartner = clean(body.amcPartner) || null;
    const lineofbussiness=clean(body.lineofbussiness) || null;
    const tallyExecutive = clean(body.tallyExecutive) || null;
    const salesPerson = clean(body.salesPerson) || null;
    const features = clean(body.features) || null;
    const supportType = clean(body.supportType) || null;
    const location = clean(body.location) || null;
    const contactPerson = clean(body.contactPerson) || null;
    const contactNumber1 = clean(body.contactNumber1) || null;
    const contactNumber2 = clean(body.contactNumber2) || null;
    const contactNumber3 = clean(body.contactNumber3) || null;
    const amcTDLAttachment = clean(body.amcTDLAttachment) || null ;
    const remark = clean(body.remark) || null;
    const daysRemaining = clean(body.daysRemaining) || null;
    const amcStatus = clean(body.amcStatus) || null;
    const renewalAction = clean(body.renewalAction) || null;
    const expiryMonth = clean(body.expiryMonth) || null;
    const dateCheck = clean(body.dateCheck) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    // const today = new Date();
    // const createdOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    if (!clientName) return res.status(400).json({ error: "Client name is required." });
    if (!amcStartDate) return res.status(400).json({ error: " AMC start date is required." });
    if (!isValidDate(amcEndDate)) return res.status(400).json({ error: "Invalid AMC end date. Use YYYY-MM-DD." });

    const sql = `
    INSERT INTO AMCMaster (
        \`Prefix\`, 
        \`Client_Name\`,
        \`AMC_Start_Date\`,
        \`AMC_End_Date\`,
        \`AMC_Partner_Name\`,
        \`LineOfBussiness\`,
        \`Tally_Executive_Name\`,
        \`Sales_Team_Person\`,
        \`Features\`,
        \`Support_Type\`,
        \`Location\`,
        \`Contact_Person_Name\`,
        \`Contact_Number_1\`,
        \`Contact_Number_2\`,
        \`Contact_Number_3\`,
        \`AMC_TDL_Attach\`,
        \`Remark\`,
        \`Days_Remaining\`,
        \`AMC_Status\`,
        \`Renewal_Action\`,
        \`Expiry_Month\`,
        \`Date_Check\`
    ) VALUES (?, ?, ?, ?, ?, ?,?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const values = [
        'AMC', clientName, amcStartDate, amcEndDate, amcPartner,lineofbussiness, tallyExecutive, salesPerson,
        features, supportType, location, contactPerson,
        contactNumber1, contactNumber2, contactNumber3, amcTDLAttachment, remark, daysRemaining,
        amcStatus, renewalAction, expiryMonth, dateCheck
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to save project:", err.message);
            return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ success: true, message: "Project added successfully.", id: result.insertId });
    });
});

// ADD NEW DATABSE CREDENTIALS – INSERT INTO MYSQL
app.post("/api/database", (req, res) => {
    const body = req.body || {};

    const clean = (value) =>
        typeof value === "string" ? value.trim() : "";

    const companyName = clean(body.companyName);
    const dbName = clean(body.dbName);
    const userName = clean(body.userName);
    const password = clean(body.password);
    const createdBy = clean(body.createdBy);
    const createdOn = new Date(
        Date.now() + 5.5 * 60 * 60 * 1000
        ).toISOString().slice(0, 19).replace("T", " ");
    const modifiedBy = clean(body.modifiedBy) || null;

    // datetime-local returns YYYY-MM-DDTHH:mm
    const modifiedOn = clean(body.modifiedOn)
        ? clean(body.modifiedOn).replace("T", " ") + ":00"
        : null;

    if (!companyName) {
        return res.status(400).json({ error: "Company name is required." });
    }

    if (!dbName) {
        return res.status(400).json({ error: "Database name is required." });
    }

    if (!userName) {
        return res.status(400).json({ error: "Username is required." });
    }

    if (!password) {
        return res.status(400).json({ error: "Password is required." });
    }

    const sql = `
        INSERT INTO DatabaseMaster (
            Prefix,
            DatabaseName,
            CompanyName,
            Createdby,
            Modifiedby,
            Password,
            Username,
            createdon,
            modifiedon
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const values = [
        "DB",
        dbName,
        companyName,
        createdBy || null,
        modifiedBy,
        password,
        userName,
        createdOn,
        modifiedOn
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to save database details:", err);

            return res.status(500).json({
                error: err.message
            });
        }

        res.status(201).json({
            success: true,
            message: "Database details added successfully.",
            id: result.insertId,
            DatabaseID: `DB-${result.insertId}`
        });
    });
});

app.post("/api/expenses", (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const empName = clean(body.empName);
    const expenseDate = clean(body.expenseDate);
    const clientName = clean(body.clientName) || null;
    const expenseType = clean(body.expenseType) || null;
    const expenseAmount = clean(body.expenseAmount) || null;
    const expenseTowards = clean(body.expenseTowards) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    // const today = new Date();
    // const createdOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    if (!empName) return res.status(400).json({ error: "Employee name is required." });
    if (!expenseDate) return res.status(400).json({ error: "Expense date is required." });
    if (!isValidDate(expenseDate)) return res.status(400).json({ error: "Invalid expense date. Use YYYY-MM-DD." });

    const sql = `
    INSERT INTO ExpenseMaster (
        \`Prefix\`,
        \`Name\`,
        \`Date\`,
        \`Company_Name\`,
        \`Expense_Type\`,
        \`Expense_Amount\`,
        \`Expense_Towards\`
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    const values = [
        'EXP', empName, expenseDate, clientName, expenseType, expenseAmount, expenseTowards
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to save expense:", err.message);
            return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ success: true, message: "Expense added successfully.", id: result.insertId });
    });
});

// ADD NEW Service Report    – INSERT INTO MYSQL

app.post("/api/servicereport", (req, res) => {

    const body = req.body || {};

    const clean = (value) =>
        typeof value === "string" ? value.trim() : "";

    const clientName = clean(body.clientName);
    const typeOfClient = clean(body.typeOfClient) || null;
    const contactPerson = clean(body.contactPerson) || null;
    const designation = clean(body.designation) || null;
    const reportDate = clean(body.reportDate) || null;
    const description = clean(body.description) || null;
    const duration = clean(body.duration) || null;
    const clientInteraction = clean(body.clientInteraction) || null;
    const typeOfWork = clean(body.typeOfWork) || null;
    const tallyExecutive = clean(body.tallyExecutive) || null;
    const emailTo = clean(body.emailTo) || null;
    const emailCc = clean(body.emailCc) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

        const date = new Date(`${value}T00:00:00Z`);

        return !Number.isNaN(date.getTime()) &&
            date.toISOString().slice(0, 10) === value;
    };

    if (!clientName) {
        return res.status(400).json({
            error: "Client name is required."
        });
    }

    if (!reportDate || !isValidDate(reportDate)) {
        return res.status(400).json({
            error: "A valid report date is required."
        });
    }

    const sql = `
        INSERT INTO ServiceReportMaster (
            Prefix,
            ClientName,
            TypeOfClient,
            ContactPerson,
            Designation,
            ReportDate,
            Description,
            Duration,
            ClientInteraction,
            TypeOfWork,
            TallyExecutive,
            EmailTo,
            EmailCc
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const values = [
        "SERV",
        clientName,
        typeOfClient,
        contactPerson,
        designation,
        reportDate,
        description,
        duration,
        clientInteraction,
        typeOfWork,
        tallyExecutive,
        emailTo,
        emailCc
    ];

    db.query(sql, values, (err, result) => {

        if (err) {
            console.error("Failed to insert service report:", err);

            return res.status(500).json({
                error: err.message
            });
        }

        const generatedId = result.insertId;
        const serviceReportNo = `SERV-${generatedId}`;

        const updateSql = `
            UPDATE ServiceReportMaster
            SET ServiceReportNo = ?
            WHERE id = ?
        `;

        db.query(
            updateSql,
            [serviceReportNo, generatedId],
            (updateErr) => {

                if (updateErr) {
                    console.error("Failed to update report number:", updateErr);

                    return res.status(500).json({
                        error: "Report inserted, but report number could not be generated."
                    });
                }

                res.status(201).json({
                    success: true,
                    message: "Service report added successfully.",
                    id: generatedId,
                    serviceReportNo: serviceReportNo
                });
            }
        );
    });
});


// ADD NEW WORK SCOPE – INSERT INTO MYSQL
app.post("/api/scope", (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const companyName = clean(body.companyName);
    const reportDashboard = clean(body.reportDashboard);
    const projectIdentity = clean(body.projectIdentity) || null;
    const clientPoc = clean(body.clientPoc) || null;
    const timeLine = clean(body.timeLine) || null;
    const maxScreens = clean(body.maxScreens) || null;
    const shareWith = clean(body.shareWith) || null;
    const noOfRefresh = clean(body.noOfRefresh) || null;
    const refreshTime = clean(body.refreshTime) || null;
    const createdBy = clean(body.createdBy) || null;
    // const createdOn = clean(body.createdOn) || null;
    const modifiedBy = clean(body.modifiedBy) || null;
    const modifiedOn = clean(body.editmodifiedOn) || null;
    const signOffBy = clean(body.signOffBy) || null;
    const signOffDate = clean(body.signOffDate) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    const today = new Date();
    const createdOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    if (!companyName) return res.status(400).json({ error: "Company name is required." });
    if (!isValidDate(signOffDate)) return res.status(400).json({ error: "Invalid sign-off date. Use YYYY-MM-DD." });

    const sql = `
    INSERT INTO WorkScopeMaster (
        \`Client_Name\`,
        \`Report_Dashboard\`,
        \`Project_Identity\`,
        \`Client_POC\`,
        \`Time_Line\`,
        \`Max_Screens\`,
        \`Share_With\`,
        \`No_Of_Refresh\`,
        \`Refresh_Time\`,
        \`Created_By\`,
        \`Created_On\`,
        \`Modified_By\`,
        \`Modified_On\`,
        \`Sign_Off_By\`,
        \`Sign_Off_Date\`
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const values = [
        companyName, reportDashboard, projectIdentity, clientPoc, timeLine, maxScreens,
        shareWith, noOfRefresh, refreshTime, createdBy, createdOn, modifiedBy, modifiedOn,
        signOffBy, signOffDate
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to save work scope:", err.message);
            return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ success: true, message: "Work scope added successfully.", id: result.insertId });
    });
});

app.post("/api/leave", (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const employeename = clean(body.employeename);
    const email = clean(body.email);

    const leaveType = clean(body.leaveType) || null;
    const leaveCategory=clean(body.leavecategory) || null;
    const fromDate = clean(body.fromDate) || null;
    const toDate = clean(body.toDate) || null;
    const reason = clean(body.reason) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    const today = new Date();
    const applicationDate = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    if (!employeename) return res.status(400).json({ error: "Employee name is required." });
    // if (!contactNumber) return res.status(400).json({ error: "Contact number is required." });

    const sql = `
    INSERT INTO LeaveApplications (
        \`Prefix\`,
        \`Name\`,
        \`Email\`,
        \`ApplicationDate\`,
        \`LeaveType\`,
        \`Leave_Category\`,
        \`FromDate\`,
        \`ToDate\`,
        \`Reason\`,
        \`Approved_By\`,
        \`Status\`
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const values = [
        'LEV', employeename, email, applicationDate, leaveType,leaveCategory, fromDate, toDate, reason, null, 'Pending'
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to apply leave:", err.message);
            return res.status(500).json({ error: err.message });
        }
        res.status(201).json({ success: true, message: "Leave application submitted .", id: result.insertId });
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


// UPDATE CLIENT DETAILS IN ClientMaster
app.put("/api/clients/:id", requireClientManager, (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const companyName = clean(body.companyName);
    const contactNumber = clean(body.contactNumber);
    const contactNo2 = clean(body.contactNo2) || null;
    const serialNumber = clean(body.serialNumber) || null;
    const location = clean(body.location) || null;
    const contactPerson = clean(body.contactPerson) || null;
    const clientType = clean(body.clientType) || null;
    const flavour = clean(body.flavour) || null;
    const tallyNetId = clean(body.tallyNetId) || null;
    const completeAddress = clean(body.completeAddress) || null;
    const modifiedBy = clean(body.modifiedBy) || null;
    const asapExecutive = clean(body.asapExecutive) || null;
    const status = clean(body.status) || "Active";
    const tssExpiryDate = clean(body.tssExpiryDate) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!companyName) return res.status(400).json({ error: "Company name is required." });
    if (!contactNumber) return res.status(400).json({ error: "Contact number is required." });
    if (!isValidDate(tssExpiryDate)) return res.status(400).json({ error: "Invalid TSS expiry date. Use YYYY-MM-DD." });

    const today = new Date();
    const modifiedOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    const sql = `
        UPDATE ClientMaster
        SET
            \`Company Name\` = ?,
            \`Address\` = ?,
            \`Location\` = ?,
            \`Contact Person\` = ?,
            \`Contact No. 1\` = ?,
            \`Contact No. 2\` = ?,
            \`Type of Client\` = ?,
            \`Flavour\` = ?,
            \`Serial No.\` = ?,
            \`Tally Net Id\` = ?,
            \`TSS Expiry Date\` = ?,
            \`ASAP Executive\` = ?,
            \`Status\` = ?,
            \`Modified By\` = ?,
            \`Modified On\` = ?
        WHERE id = ?
    `;
    const values = [
        companyName, completeAddress, location, contactPerson, contactNumber,
        contactNo2, clientType, flavour, serialNumber, tallyNetId,
        tssExpiryDate, asapExecutive, status, modifiedBy, modifiedOn, req.params.id
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to update client:", err.message);
            return res.status(500).json({ error: err.message });
        }
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: "Client record not found or no values changed." });
        }
        res.json({ success: true, message: "Client updated successfully." });
    });
});

app.put("/api/projects/:id", requireProjectManager, (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const clientName = clean(body.editclientName);
    const StartDate = clean(body.editStartDate);
    const EndDate = clean(body.editEndDate) || null;
    const clientPOC = clean(body.editclientPOC) || null;
    const contactNumber = clean(body.editcontactNumber) || null;
    const clientemailid = clean(body.editclientemailid) || null;
    const asapPOC = clean(body.editasapPOC) || null;
    const lineofbusiness = clean(body.editlineofbusiness) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!clientName) return res.status(400).json({ error: "Client name is required." });
    if (!StartDate) return res.status(400).json({ error: "AMC start date is required." });
    if (!isValidDate(StartDate)) return res.status(400).json({ error: "Invalid AMC start date. Use YYYY-MM-DD." });
    if (!isValidDate(EndDate)) return res.status(400).json({ error: "Invalid AMC end date. Use YYYY-MM-DD." });

    const today = new Date();
    const modifiedOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    const sql = `
    UPDATE ProjectMaster
    SET
        \`Client Name\` = ?,
        \`Client POC\` = ?,
        \`Client EmailId\` = ?,
        \`Client ContactNo\` = ?,
        \`ASAP POC\` = ?,
        \`Start Date\` = ?,
        \`End Date\` = ?,
        \`Line of Business\` = ?
    WHERE \`ID\` = ?
    `;
    const values = [
        clientName,
        clientPOC,
        clientemailid,
        contactNumber,
        asapPOC,
        StartDate,
        EndDate,
        lineofbusiness,
        req.params.id
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to update Project:", err.message);
            return res.status(500).json({ error: err.message });
        }
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: "Project record not found or no values changed." });
        }
        res.json({ success: true, message: "Project updated successfully." });
    });
});

app.put("/api/amcmasters/:id", requireAMCManager, (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const clientName = clean(body.clientName);
    const amcStartDate = clean(body.amcStartDate);
    const amcEndDate = clean(body.amcEndDate) || null;
    const amcPartner = clean(body.amcPartner) || null;
    const lineofbussiness=clean(body.lineofbussiness) || null;
    const tallyExecutive = clean(body.tallyExecutive) || null;
    const salesPerson = clean(body.salesPerson) || null;
    const features = clean(body.features) || null;
    const supportType = clean(body.supportType) || null;
    const location = clean(body.location) || null;
    const contactPerson = clean(body.contactPerson) || null;
    const contactNumber1 = clean(body.contactNumber1) || null;
    const contactNumber2 = clean(body.contactNumber2) || null;
    const contactNumber3 = clean(body.contactNumber3) || null;
    const amcTDLAttachment = clean(body.amcTDLAttachment) || null ;
    const remark = clean(body.remark) || null;
    const daysRemaining = clean(body.daysRemaining) || null;
    const amcStatus = clean(body.amcStatus) || null;
    const renewalAction = clean(body.renewalAction) || null;
    const expiryMonth = clean(body.expiryMonth) || null;
    const dateCheck = clean(body.dateCheck) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!clientName) return res.status(400).json({ error: "Client name is required." });
    if (!amcStartDate) return res.status(400).json({ error: "AMC start date is required." });
    if (!isValidDate(amcStartDate)) return res.status(400).json({ error: "Invalid AMC start date. Use YYYY-MM-DD." });
    if (!isValidDate(amcEndDate)) return res.status(400).json({ error: "Invalid AMC end date. Use YYYY-MM-DD." });

    const today = new Date();
    const modifiedOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    const sql = `
    UPDATE AMCMaster
    SET
        \`Client_Name\` = ?,
        \`AMC_Start_Date\` = ?,
        \`AMC_End_Date\` = ?,
        \`AMC_Partner_Name\` = ?,
        \`LineOfBussiness\`= ?,
        \`Tally_Executive_Name\` = ?,
        \`Sales_Team_Person\` = ?,
        \`Features\` = ?,
        \`Support_Type\` = ?,
        \`Location\` = ?,
        \`Contact_Person_Name\` = ?,
        \`Contact_Number_1\` = ?,
        \`Contact_Number_2\` = ?,
        \`Contact_Number_3\` = ?,
        \`AMC_TDL_Attach\` = ?,
        \`Remark\` = ?,
        \`Days_Remaining\` = ?,
        \`AMC_Status\` = ?,
        \`Renewal_Action\` = ?,
        \`Expiry_Month\` = ?,
        \`Date_Check\` = ?
    WHERE \`Sr_No\` = ?
    `;
    const values = [
         clientName, amcStartDate, amcEndDate, amcPartner,lineofbussiness, tallyExecutive, salesPerson, 
        features, supportType, location, contactPerson,
        contactNumber1, contactNumber2, contactNumber3, amcTDLAttachment, remark, daysRemaining,
        amcStatus, renewalAction, expiryMonth, dateCheck, req.params.id
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to update AMC:", err.message);
            return res.status(500).json({ error: err.message });
        }
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: "AMC record not found or no values changed." });
        }
        res.json({ success: true, message: "AMC updated successfully." });
    });
});


// UPDATE DATABASE CREDENTIALS IN DatabaseMaster
app.put("/api/database/:id", (req, res) => {

    const id = Number(req.params.id);
    const body = req.body || {};

    const clean = value =>
        typeof value === "string" ? value.trim() : "";

    const companyName = clean(body.editcompanyName);
    const dbName = clean(body.editdbName);
    const userName = clean(body.edituserName);
    const password = clean(body.editpassword);
    const modifiedBy = clean(body.editmodifiedBy);
    const modifiedOn = clean(body.editmodifiedOn).replace("T", " ");

    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: "Invalid Database ID." });
    }

    if (!companyName || !dbName || !userName || !modifiedBy || !modifiedOn) {
        return res.status(400).json({
            error: "Please fill all required fields."
        });
    }

    let sql = `
        UPDATE DatabaseMaster
        SET
            CompanyName = ?,
            DatabaseName = ?,
            Username = ?,
            Modifiedby = ?,
            Modifiedon = ?
    `;

    const values = [
        companyName,
        dbName,
        userName,
        modifiedBy,
        modifiedOn
    ];

    if (password) {
        sql += `, Password = ?`;
        values.push(password);
    }

    sql += ` WHERE id = ?`;
    values.push(id);

    db.query(sql, values, (err, result) => {

        if (err) {
            console.error("Database update error:", err);
            return res.status(500).json({ error: err.message });
        }

        if (result.affectedRows === 0) {
            return res.status(404).json({
                error: "Database record not found."
            });
        }

        res.json({
            success: true,
            message: "Database credentials updated successfully."
        });
    });
});

// UPDATE SERVICE REPORT DETAILS IN ServiceReportMaster
app.put("/api/services/:id", (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const serviceReportNo = clean(body.serviceReportNo);
    const clientName = clean(body.clientName);
    const typeOfClient = clean(body.typeOfClient) || null;
    const contactPerson = clean(body.contactPerson) || null;
    const designation = clean(body.designation) || null;
    const reportDate = clean(body.reportDate) || null;
    const description = clean(body.description) || null;
    const duration = clean(body.duration) || null;
    const clientInteraction = clean(body.clientInteraction) || null;
    const typeOfWork = clean(body.typeOfWork) || null;
    const tallyExecutive = clean(body.tallyExecutive) || null;
    const emailTo = clean(body.emailTo) || null;
    const emailCc = clean(body.emailCc) || null;

    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!clientName) return res.status(400).json({ error: "Client name is required." });
    if (!reportDate) return res.status(400).json({ error: "Report date is required." });
    if (!isValidDate(reportDate)) return res.status(400).json({ error: "Invalid report date. Use YYYY-MM-DD." });

    const today = new Date();
    const modifiedOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    const sql = `
    UPDATE ServiceReportMaster
    SET
        \`ClientName\` = ?,
        \`Designation\` = ?,
        \`ContactPerson\` = ?,
        \`ReportDate\` = ?,
        \`Description\` = ?,
        \`Duration\` = ?,
        \`ClientInteraction\` = ?,
        \`TypeOfWork\` = ?,
        \`TallyExecutive\` = ?,
        \`EmailTo\` = ?,
        \`EmailCc\` = ?
    WHERE \`ServiceReportNo\` = ?
    `;
    const values = [
        clientName, designation, contactPerson, reportDate, description, duration,
         clientInteraction, typeOfWork, tallyExecutive,
          emailTo, emailCc, req.params.id
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to update Service Report:", err.message);
            return res.status(500).json({ error: err.message });
        }
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: "Service Report record not found or no values changed." });
        }
        res.json({ success: true, message: "Service Report updated successfully." });
    });
});

app.put("/api/scope/:id", (req, res) => {
    const body = req.body || {};

    const clean = (value) =>
        typeof value === "string" ? value.trim() : "";

    const projectIdentity = clean(body.editprojectIdentity);
    const companyName = clean(body.editcompanyName);
    const reportDashboard = clean(body.editreportDashboard);
    const clientPoc = clean(body.editclientPoc);
    const timeLine = clean(body.edittimeLine);
    const maxScreens = Number(body.editmaxScreens);

    const shareWith = clean(body.editshareWith) || null;
    const noOfRefresh = body.editnoOfRefresh
        ? Number(body.editnoOfRefresh)
        : null;
    const refreshTime = clean(body.editrefreshTime) || null;

    const modifiedBy = clean(body.editmodifiedBy) || null;

    const modifiedOn = clean(body.editmodifiedOn)
        .replace("T", " ");

    const signOffBy = clean(body.editsignOffBy) || null;
    const signOffDate = clean(body.editsignOffDate) || null;

    if (!projectIdentity) {
        return res.status(400).json({ error: "Project Identity is required." });
    }

    if (!companyName) {
        return res.status(400).json({ error: "Company Name is required." });
    }

    if (!reportDashboard || !clientPoc || !timeLine || !maxScreens) {
        return res.status(400).json({ error: "Please fill all required fields." });
    }

    const sql = `
        UPDATE WorkScopeMaster
        SET
            Client_Name = ?,
            Report_Dashboard = ?,
            Project_Identity = ?,
            Client_POC = ?,
            Time_Line = ?,
            Max_Screens = ?,
            Share_With = ?,
            No_Of_Refresh = ?,
            Refresh_Time = ?,
            Modified_By = ?,
            Modified_On = ?,
            Sign_Off_By = ?,
            Sign_Off_Date = ?
        WHERE id = ?
    `;

    const values = [
        companyName,
        reportDashboard,
        projectIdentity,
        clientPoc,
        timeLine,
        maxScreens,
        shareWith,
        noOfRefresh,
        refreshTime,
        modifiedBy,
        modifiedOn,
        signOffBy,
        signOffDate,
        req.params.id
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Work Scope update error:", err);
            return res.status(500).json({ error: err.message });
        }

        if (result.affectedRows === 0) {
            return res.status(404).json({
                error: "Work Scope record not found."
            });
        }

        res.json({
            success: true,
            message: "Work Scope updated successfully."
        });
    });
});

// UPDATE EXPENSE DETAILS IN ExpenseMaster
app.put("/api/expenses/:id", (req, res) => {
    const body = req.body || {};
    const clean = (value) => typeof value === "string" ? value.trim() : "";

    const empName = clean(body.empName);
    const clientName = clean(body.clientName);
    const expenseDate = clean(body.expenseDate) || null;
    const expenseAmount = clean(body.expenseAmount) || null;
    const expenseType = clean(body.expenseType) || null;
    const expenseTowards = clean(body.expenseTowards) || null;
    const isValidDate = (value) => {
        if (!value) return true;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!clientName) return res.status(400).json({ error: "Client name is required." });
    if (!expenseDate) return res.status(400).json({ error: "Expense date is required." });
    if (!isValidDate(expenseDate)) return res.status(400).json({ error: "Invalid expense date. Use YYYY-MM-DD." });
    if (!expenseAmount) return res.status(400).json({ error: "Expense amount is required." });

    const today = new Date();
    const modifiedOn = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");

    const sql = `
    UPDATE ExpenseMaster
    SET
        \`Company_Name\` = ?,
        \`Date\` = ?,
        \`Expense_Amount\` = ?,
        \`Expense_Type\` = ?,
        \`Expense_Towards\` = ?
    WHERE \`id\` = ?
    `;
    const values = [
         clientName, expenseDate, expenseAmount, expenseType, expenseTowards, req.params.id
    ];

    db.query(sql, values, (err, result) => {
        if (err) {
            console.error("Failed to update Expense:", err.message);
            return res.status(500).json({ error: err.message });
        }
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: "Expense record not found or no values changed." });
        }
        res.json({ success: true, message: "Expense updated successfully." });
    });
});


app.put("/api/leaves/:id/decision", (req, res) => {

    const leaveId = req.params.id;
    const { status, approvedBy } = req.body;

    if (!["Approved", "Rejected"].includes(status)) {
        return res.status(400).json({
            error: "Invalid leave status."
        });
    }

    if (!approvedBy || !approvedBy.trim()) {
        return res.status(400).json({
            error: "Approver name is required."
        });
    }

    const sql = `
        UPDATE LeaveApplications as l
        SET
            l.Status = ?,
            l.Approved_By = ?,
            l.Rejection_Reason = CASE WHEN ? = 'Rejected' THEN ? ELSE NULL END
        WHERE CONCAT(l.Prefix, '-', l.id) = ?
    `;

    db.query(sql, [status, approvedBy.trim(), status, req.body.rejectionReason, leaveId], (err, result) => {

        if (err) {
            console.error("Leave decision error:", err);

            return res.status(500).json({
                error: err.message
            });
        }

        if (result.affectedRows === 0) {
            return res.status(404).json({
                error: "Leave application not found."
            });
        }

        res.json({
            success: true,
            message: `Leave ${status.toLowerCase()} successfully.`,
            status: status,
            approvedBy: approvedBy.trim(),
            rejectionReason: status === "Rejected" ? req.body.rejectionReason : null
        });

    });
});

// 5. Update Employee details in EmployeeMaster (EmployeeCode stays locked)
app.put("/api/employees/:code", requireEmployeeManager, (req, res) => {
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

app.get("/api/scope/projects", (req, res) => {

    const sql = `
        SELECT
            CONCAT(Prefix, '-', ID) AS ProjectIdentity,
            \`Client Name\` AS ClientName
        FROM ProjectMaster
        ORDER BY ID ASC
    `;

    db.query(sql, (err, results) => {

        if (err) {
            console.error("Failed to fetch projects:", err.message);
            return res.status(500).json({ error: err.message });
        }

        res.json(results);
    });
});

app.get("/api/employeeslist", (req, res) => {

    const sql = `
        select \`name\`,\`EmailID\` from employeemaster;
    `;

    db.query(sql, (err, results) => {

        if (err) {
            console.error("Failed to fetch employees:", err.message);
            return res.status(500).json({ error: err.message });
        }

        res.json(results);
    });
});


app.get("/api/cloudmaster", async (req, res) => {
    try {
        const sql = `
            SELECT
                id,
                CONCAT(Prefix, '-', LPAD(id, 4, '0')) AS ServerNo,
                ClientName,
                ServerName,
                StaticIP,
                Port,
                LocalIP,
                UserName,
                StartDate,
                RenewDate,
                RAM,
                HardDisk,
                Core,
                ContactPersonName,
                ContactNo,
                Remark
            FROM CloudMaster
            ORDER BY id DESC
        `;

        const [results] = await promiseDB.execute(sql);
        

        res.status(200).json(results);

    } catch (error) {
        console.error("Error fetching cloud servers:", error);
        res.status(500).json({
            message: "Failed to load cloud servers."
        });
    }
});

app.post("/api/cloudmaster", requireCloudManager, async (req, res) => {
    try {
        const {
            clientName,
            serverName,
            staticIp,
            port,
            localIp,
            userName,
            password,
            startDate,
            renewDate,
            ram,
            hardDisk,
            core,
            contactPersonName,
            contactNo,
            remark
        } = req.body;

        if (!clientName || !serverName || !userName || !password) {
            return res.status(400).json({
                message: "Client Name, Server Name, Username and Password are required."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 12);

        const sql = `
            INSERT INTO CloudMaster (
                ClientName,
                ServerName,
                StaticIP,
                Port,
                LocalIP,
                UserName,
                Password,
                StartDate,
                RenewDate,
                RAM,
                HardDisk,
                Core,
                ContactPersonName,
                ContactNo,
                Remark
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        const values = [
            clientName,
            serverName,
            staticIp || null,
            port || null,
            localIp || null,
            userName,
            hashedPassword,
            startDate || null,
            renewDate || null,
            ram || null,
            hardDisk || null,
            core || null,
            contactPersonName || null,
            contactNo || null,
            remark || null
        ];

        const [result] =await promiseDB.execute(sql, values);

        res.status(201).json({
            message: "Cloud server added successfully.",
            id: result.insertId,
            ServerNo: `SRV-${String(result.insertId).padStart(4, "0")}`
        });

    } catch (error) {
        console.error("Error adding cloud server:", error);

        res.status(500).json({
            message: "Failed to add cloud server."
        });
    }
});


app.put("/api/cloudmaster/:id", requireCloudManager, async (req, res) => {
    try {
        const serverId = Number(req.params.id);

        if (!Number.isInteger(serverId) || serverId <= 0) {
            return res.status(400).json({
                message: "Invalid server ID."
            });
        }

        const {
            clientName,
            serverName,
            staticIp,
            port,
            localIp,
            userName,
            password,
            startDate,
            renewDate,
            ram,
            hardDisk,
            core,
            contactPersonName,
            contactNo,
            remark
        } = req.body;

        if (!clientName || !serverName || !userName) {
            return res.status(400).json({
                message: "Client Name, Server Name and Username are required."
            });
        }

        const fields = [
            "ClientName = ?",
            "ServerName = ?",
            "StaticIP = ?",
            "Port = ?",
            "LocalIP = ?",
            "UserName = ?",
            "StartDate = ?",
            "RenewDate = ?",
            "RAM = ?",
            "HardDisk = ?",
            "Core = ?",
            "ContactPersonName = ?",
            "ContactNo = ?",
            "Remark = ?"
        ];

        const values = [
            clientName,
            serverName,
            staticIp || null,
            port || null,
            localIp || null,
            userName,
            startDate || null,
            renewDate || null,
            ram || null,
            hardDisk || null,
            core || null,
            contactPersonName || null,
            contactNo || null,
            remark || null
        ];

        // Update password only if a new password was entered.
        if (password && password.trim() !== "") {
            const hashedPassword = await bcrypt.hash(password, 12);
            fields.push("Password = ?");
            values.push(hashedPassword);
        }

        values.push(serverId);

        const sql = `
            UPDATE CloudMaster
            SET ${fields.join(", ")}
            WHERE id = ?
        `;

        const [result] = await promiseDB.execute(sql, values);

        if (result.affectedRows === 0) {
            const [existing] = await db.execute(
                "SELECT id FROM CloudMaster WHERE id = ?",
                [serverId]
            );

            if (existing.length === 0) {
                return res.status(404).json({
                    message: "Cloud server not found."
                });
            }
        }

        res.status(200).json({
            message: "Cloud server updated successfully."
        });

    } catch (error) {
        console.error("Error updating cloud server:", error);

        res.status(500).json({
            message: "Failed to update cloud server."
        });
    }
});


app.get("/api/cloudmaster/:id/users", requireCloudManager, async (req, res) => {
    try {
        const serverId = Number(req.params.id);

        if (!Number.isInteger(serverId) || serverId <= 0) {
            return res.status(400).json({
                message: "Invalid server ID."
            });
        }

        const sql = `
            SELECT
                id,
                CloudMasterID,
                Username,
                Password
            FROM CloudUserMaster
            WHERE CloudMasterID = ?
            ORDER BY id ASC
        `;

        const [results] = await promiseDB.execute(sql, [serverId]);
        // const [results] = await promiseDB.execute(sql);
        res.status(200).json(results);

    } catch (error) {
        console.error("Error fetching cloud users:", error);

        res.status(500).json({
            message: "Failed to load server users."
        });
    }
});



app.post("/api/cloudmaster/:id/users", requireCloudManager, async (req, res) => {
    try {
        const serverId = Number(req.params.id);
        const { username, password } = req.body;

        if (!Number.isInteger(serverId) || serverId <= 0) {
            return res.status(400).json({
                message: "Invalid server ID."
            });
        }

        if (!username || !password) {
            return res.status(400).json({
                message: "Username and Password are required."
            });
        }

        // Check whether the parent server exists.
        const [server] = await promiseDB.execute(
            "SELECT id FROM CloudMaster WHERE id = ?",
            [serverId]
        );

        if (server.length === 0) {
            return res.status(404).json({
                message: "Cloud server not found."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 12);

        const sql = `
            INSERT INTO CloudUserMaster (
                CloudMasterID,
                Username,
                Password
            )
            VALUES (?, ?, ?)
        `;

        const [result] = await promiseDB.execute(sql, [
            serverId,
            username.trim(),
            hashedPassword
        ]);

        res.status(201).json({
            message: "Server user added successfully.",
            id: result.insertId
        });

    } catch (error) {
        console.error("Error adding cloud user:", error);

        res.status(500).json({
            message: "Failed to add server user."
        });
    }
});




app.delete("/api/cloudusers/:id", requireCloudManager, async (req, res) => {
    try {
        const userId = Number(req.params.id);

        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({
                message: "Invalid user ID."
            });
        }

        const sql = `
            DELETE FROM CloudUserMaster
            WHERE id = ?
        `;

        const [result] = await db.execute(sql, [userId]);

        if (result.affectedRows === 0) {
            return res.status(404).json({
                message: "Cloud user not found."
            });
        }

        res.status(200).json({
            message: "Cloud user deleted successfully."
        });

    } catch (error) {
        console.error("Error deleting cloud user:", error);

        res.status(500).json({
            message: "Failed to delete cloud user."
        });
    }
});



db.getConnection((connectionErr, connection) => {
    if (connectionErr) {
        console.error("MySQL connection failed:", connectionErr.message);
        return;
    }
    connection.release();

    console.log("Connected to MySQL database!");
    initializeAttendanceTable((attendanceSchemaErr) => {
        if (attendanceSchemaErr) {
            console.error("Failed to initialize attendance table:", attendanceSchemaErr.message);
            return db.end();
        }

        initializeUsersTable((userSchemaErr) => {
            if (userSchemaErr) {
                console.error("Failed to initialize users table:", userSchemaErr.message);
                return db.end();
            }

            app.listen(port, () => {
                console.log(`Server running on https://localhost:${port}`);
            });

            // const sslOptions = {
            //     key: fs.readFileSync(
            //         path.join(__dirname, "192.168.2.61-key.pem")
            //     ),

            //     cert: fs.readFileSync(
            //         path.join(__dirname, "192.168.2.61.pem")
            //     )
            // };

            // https.createServer(sslOptions, app).listen(port, () => {
            //     console.log(`HTTPS Server running on https://192.168.2.61:${port}`);
            // });
        });
    });
});
const zlib = require('zlib');
const MAIL_TOP = Math.min(Math.max(Number(process.env.MAIL_TOP) || 25, 1), 100);
const CACHE_TTL_MS = Math.max(Number(process.env.CACHE_TTL_SECONDS) || 60, 10) * 1000;
const FORCE_REFRESH_COOLDOWN_MS = 5000;
const IGNORE_SUBJECTS = (process.env.IGNORE_SUBJECTS || 'Service Report')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

function isIgnoredSubject(subject) {
  const text = String(subject || '').toLowerCase();
  return IGNORE_SUBJECTS.some((term) => text.includes(term));
}

// -----------------------------------------------------------------------------
// 1. Microsoft Graph Mode & Configuration (Certificate or Client Secret)
// -----------------------------------------------------------------------------
function resolveCertPaths() {
  const certPath = process.env.CERT_PATH ? path.resolve(__dirname, process.env.CERT_PATH) : '';
  const keyPath = process.env.CERT_KEY_PATH ? path.resolve(__dirname, process.env.CERT_KEY_PATH) : '';
  return { certPath, keyPath };
}

function hasCertConfig() {
  const { certPath, keyPath } = resolveCertPaths();
  return Boolean(certPath && keyPath && fs.existsSync(certPath) && fs.existsSync(keyPath));
}

function getAuthMethod() {
  if (hasCertConfig()) return 'certificate';
  if (process.env.CLIENT_SECRET) return 'client_secret';
  return 'none';
}

function getMissingEnv() {
  const missing = [];
  if (!process.env.TENANT_ID) missing.push('TENANT_ID');
  if (!process.env.CLIENT_ID) missing.push('CLIENT_ID');
  if (getAuthMethod() === 'none') missing.push('CERT_PATH/CERT_KEY_PATH (or CLIENT_SECRET)');
  if (!process.env.IT_MAILBOX) missing.push('IT_MAILBOX');
  return missing;
}

function hasEntraConfig() {
  return getMissingEnv().length === 0;
}

function isDemoMode() {
  return String(process.env.DEMO_MODE).toLowerCase() === 'true' || !hasEntraConfig();
}

function createClientAssertion(tokenUrl) {
  const { certPath, keyPath } = resolveCertPaths();
  const certPem = fs.readFileSync(certPath);
  const privateKeyPem = fs.readFileSync(keyPath, 'utf8');
  const x509 = new crypto.X509Certificate(certPem);
  const x5t = crypto.createHash('sha1').update(x509.raw).digest('base64url');
  const x5tS256 = crypto.createHash('sha256').update(x509.raw).digest('base64url');

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', x5t, 'x5t#S256': x5tS256 };
  const payload = {
    aud: tokenUrl,
    exp: now + 600,
    iss: process.env.CLIENT_ID,
    jti: crypto.randomUUID(),
    nbf: now - 60,
    sub: process.env.CLIENT_ID,
  };

  const b64Header = Buffer.from(JSON.stringify(header)).toString('base64url');
  const b64Payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = `${b64Header}.${b64Payload}`;
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(signingInput), privateKeyPem)
    .toString('base64url');

  return `${signingInput}.${signature}`;
}

// Sample emails used only when DEMO_MODE=true or CLIENT_SECRET / IT_MAILBOX is missing
const DEMO_EMAILS = [
  {
    id: 'demo-1',
    subject: 'VPN access not working after password reset',
    from: { emailAddress: { name: 'Riya Sharma', address: 'riya.sharma@company.com' } },
    toRecipients: [{ emailAddress: { name: 'IT Support', address: 'support@asapadvisors.co.in' } }],
    receivedDateTime: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
    isRead: false,
    hasAttachments: false,
    bodyPreview: 'Hi IT Team, I reset my Windows password this morning and now the VPN client keeps rejecting my login...',
    body: {
      contentType: 'html',
      content:
        '<p>Hi IT Team,</p><p>I reset my Windows password this morning and now the VPN client keeps rejecting my login with <strong>Error 691</strong>.</p><p>Could you please check if my account is locked or needs a sync?</p><p>Thanks,<br>Riya</p>',
    },
  },
  {
    id: 'demo-2',
    subject: 'Request: License activation for Microsoft Visio',
    from: { emailAddress: { name: 'Arjun Mehta', address: 'arjun.mehta@company.com' } },
    toRecipients: [{ emailAddress: { name: 'IT Support', address: 'support@asapadvisors.co.in' } }],
    receivedDateTime: new Date(Date.now() - 95 * 60 * 1000).toISOString(),
    isRead: false,
    hasAttachments: true,
    attachments: [
      {
        id: 'att-demo-1',
        name: 'Visio-Manager-Approval.txt',
        contentType: 'text/plain',
        size: 184,
        contentBytes: Buffer.from(
          'Approval Reference: APR-2026-041\nApproved By: Operations Head\nRequested License: Microsoft Visio Plan 2\nEmployee: Arjun Mehta (EMP-204)\nStatus: Approved\n'
        ).toString('base64'),
      },
    ],
    bodyPreview: 'Hello Support, manager approval is attached for a Visio Plan 2 license for the Q1 operations workflow...',
    body: {
      contentType: 'html',
      content:
        '<p>Hello Support,</p><p>Manager approval is attached for a <strong>Visio Plan 2</strong> license for the Q1 operations workflow diagrams.</p><ul><li>Employee ID: EMP-204</li><li>Department: Operations</li><li>Duration: 12 months</li></ul><p>Regards,<br>Arjun</p>',
    },
  },
  {
    id: 'demo-3',
    subject: 'Conference Room B projector showing No Signal',
    from: { emailAddress: { name: 'Neha Verma', address: 'neha.verma@company.com' } },
    toRecipients: [{ emailAddress: { name: 'IT Support', address: 'support@asapadvisors.co.in' } }],
    receivedDateTime: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
    isRead: true,
    hasAttachments: false,
    bodyPreview: 'We have a client presentation at 4 PM today in Conference Room B and the HDMI cable is not detecting laptops...',
    body: {
      contentType: 'html',
      content:
        '<p>Hi Team,</p><p>We have a client presentation at <strong>4:00 PM today</strong> in Conference Room B and the HDMI cable is showing <em>No Signal</em> on two different laptops.</p><p>Please send someone over before 3:30 PM if possible.</p><p>Best,<br>Neha</p>',
    },
  },
  {
    id: 'demo-4',
    subject: 'New joiner laptop & email setup — Vikram Nair (Monday)',
    from: { emailAddress: { name: 'HR Onboarding', address: 'hr@company.com' } },
    toRecipients: [{ emailAddress: { name: 'IT Support', address: 'support@asapadvisors.co.in' } }],
    receivedDateTime: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(),
    isRead: true,
    hasAttachments: false,
    bodyPreview: 'Reminder: Vikram Nair joins the Finance team on Monday. Please prepare laptop, Outlook ID, and Teams access...',
    body: {
      contentType: 'text',
      content:
        'Hi IT Team,\n\nReminder: Vikram Nair joins the Finance team on Monday.\nPlease prepare:\n- Windows laptop (standard Finance profile)\n- Company Outlook email ID\n- Microsoft Teams & SharePoint access\n\nThank you,\nHR Onboarding',
    },
  },
];

// -----------------------------------------------------------------------------
// 2. Token & Inbox Caching
// -----------------------------------------------------------------------------
let tokenCache = { accessToken: null, expiresAt: 0 };
let listCache = { result: null, fetchedAt: 0 };
const cursorStore = new Map();
const MAX_CURSORS = 50;
const PAGE_TARGET_EMAILS = Math.min(Math.max(Number(process.env.PAGE_SIZE) || 50, 10), 200);
const MAX_GRAPH_PAGES_PER_CALL = 10;
const detailCache = new Map();
const DETAIL_CACHE_TTL_MS = 10 * 60 * 1000;
const DETAIL_CACHE_MAX = 50;

function saveCursor(nextLink) {
  if (!nextLink) return null;
  if (cursorStore.size >= MAX_CURSORS) {
    const oldest = cursorStore.keys().next().value;
    cursorStore.delete(oldest);
  }
  const token = crypto.randomUUID();
  cursorStore.set(token, { nextLink, createdAt: Date.now() });
  return token;
}

function stripCidImages(html) {
  return String(html || '').replace(/<img\b[^>]*\bsrc=["']cid:[^"']*["'][^>]*>/gi, '');
}

function setDetailCache(key, value) {
  if (detailCache.size >= DETAIL_CACHE_MAX) {
    const oldestKey = detailCache.keys().next().value;
    detailCache.delete(oldestKey);
  }
  detailCache.set(key, { value, cachedAt: Date.now() });
}

function sendJsonFast(req, res, payload) {
  const json = JSON.stringify(payload);
  const acceptsGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
  if (acceptsGzip && json.length > 1024) {
    zlib.gzip(Buffer.from(json), (err, zipped) => {
      if (err) {
        res.setHeader('Content-Type', 'application/json');
        return res.send(json);
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'application/json');
      res.send(zipped);
    });
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.send(json);
}

function friendlyGraphError(rawMessage, statusCode) {
  const msg = String(rawMessage || '');
  if (/AADSTS700027|certificate with identifier|Client assertion/i.test(msg)) {
    return 'Certificate not recognized by Entra ID. Upload certs/public.cer under Certificates & secrets -> Certificates.';
  }
  if (/invalid_client|AADSTS7000215/i.test(msg)) {
    return 'Invalid CLIENT_SECRET. Copy the secret "Value" (not the Secret ID) from Entra ID.';
  }
  if (/AADSTS700016|application with identifier/i.test(msg)) {
    return 'Invalid CLIENT_ID or TENANT_ID. Double-check both IDs in Entra ID Overview.';
  }
  if (/AADSTS90002|Tenant .* not found/i.test(msg)) {
    return 'Invalid TENANT_ID. Check your Directory (tenant) ID in Entra ID.';
  }
  if (statusCode === 403 || /ErrorAccessDenied|Access is denied/i.test(msg)) {
    return 'Access denied. Confirm Mail.Read (Application) has Admin Consent granted and Exchange RBAC allows IT_MAILBOX.';
  }
  if (/MailboxNotEnabledForRESTAPI|ErrorInvalidUser|ResourceNotFound/i.test(msg)) {
    return 'Mailbox not found or not enabled for Graph API. Verify IT_MAILBOX is a valid Microsoft 365 mailbox.';
  }
  return msg || `Microsoft Graph request failed (${statusCode})`;
}

async function getGraphToken() {
  const now = Date.now();
  if (tokenCache.accessToken && now < tokenCache.expiresAt) {
    return tokenCache.accessToken;
  }

  const tenantId = encodeURIComponent(process.env.TENANT_ID);
  const url = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;

  const authMethod = getAuthMethod();
  const params = new URLSearchParams({
    client_id: process.env.CLIENT_ID,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });

  if (authMethod === 'certificate') {
    params.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    params.set('client_assertion', createClientAssertion(url));
  } else {
    params.set('client_secret', process.env.CLIENT_SECRET);
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    const raw = data.error_description || data.error || `Token request failed (${res.status})`;
    throw new Error(friendlyGraphError(raw, res.status));
  }

  const ttlMs = Math.max((Number(data.expires_in) || 3600) - 60, 30) * 1000;
  tokenCache = {
    accessToken: data.access_token,
    expiresAt: now + ttlMs,
  };
  return tokenCache.accessToken;
}

async function fetchInboxList(forceRefresh = false, cursorToken = null) {
  const now = Date.now();

  if (!cursorToken && listCache.result) {
    const age = now - listCache.fetchedAt;
    if (!forceRefresh && age < CACHE_TTL_MS) {
      return { ...listCache.result, fetchedAt: listCache.fetchedAt, cached: true };
    }
    if (forceRefresh && age < FORCE_REFRESH_COOLDOWN_MS) {
      return { ...listCache.result, fetchedAt: listCache.fetchedAt, cached: true };
    }
  }

  const token = await getGraphToken();
  const mailbox = encodeURIComponent(process.env.IT_MAILBOX);
  const headers = { Authorization: `Bearer ${token}` };

  let nextUrl = null;
  let folderMeta = null;

  if (cursorToken) {
    const entry = cursorStore.get(cursorToken);
    if (!entry) {
      throw new Error('Pagination expired. Please click Refresh.');
    }
    nextUrl = entry.nextLink;
  } else {
    nextUrl =
      `https://graph.microsoft.com/v1.0/users/${mailbox}/mailFolders/Inbox/messages` +
      `?$top=100` +
      `&$select=id,subject,from,receivedDateTime,bodyPreview,isRead,hasAttachments` +
      `&$orderby=receivedDateTime desc`;
    // Fetch Inbox totals in parallel on initial load
    folderMeta = fetch(
      `https://graph.microsoft.com/v1.0/users/${mailbox}/mailFolders/Inbox?$select=totalItemCount,unreadItemCount`,
      { headers }
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }

  const emails = [];
  let pages = 0;

  while (nextUrl && emails.length < PAGE_TARGET_EMAILS && pages < MAX_GRAPH_PAGES_PER_CALL) {
    const res = await fetch(nextUrl, { headers });
    const data = await res.json();
    if (!res.ok) {
      const raw = data?.error?.message || `Graph API error (${res.status})`;
      throw new Error(friendlyGraphError(raw, res.status));
    }

    for (const mail of data.value || []) {
      if (isIgnoredSubject(mail.subject)) continue;
      emails.push({
        id: mail.id,
        subject: mail.subject || '(No Subject)',
        fromName: mail.from?.emailAddress?.name || '',
        fromAddress: mail.from?.emailAddress?.address || 'Unknown',
        receivedDateTime: mail.receivedDateTime,
        bodyPreview: mail.bodyPreview || '',
        isRead: Boolean(mail.isRead),
        hasAttachments: Boolean(mail.hasAttachments),
      });
    }

    nextUrl = data['@odata.nextLink'] || null;
    pages++;
  }

  const nextCursor = saveCursor(nextUrl);
  const meta = folderMeta ? await folderMeta : null;
  const result = {
    emails,
    nextCursor,
    hasMore: Boolean(nextCursor),
    inboxTotal: meta?.totalItemCount ?? null,
    inboxUnread: meta?.unreadItemCount ?? null,
  };

  if (!cursorToken) {
    listCache = { result, fetchedAt: now };
  }
  return { ...result, fetchedAt: now, cached: false };
}

async function fetchEmailDetail(id) {
  const cached = detailCache.get(id);
  if (cached && Date.now() - cached.cachedAt < DETAIL_CACHE_TTL_MS) {
    return cached.value;
  }

  const token = await getGraphToken();
  const mailbox = encodeURIComponent(process.env.IT_MAILBOX);
  const messageId = encodeURIComponent(id);
  const graphUrl =
    `https://graph.microsoft.com/v1.0/users/${mailbox}/messages/${messageId}` +
    `?$select=id,subject,from,toRecipients,receivedDateTime,body,isRead,hasAttachments`;
  const attUrl =
    `https://graph.microsoft.com/v1.0/users/${mailbox}/messages/${messageId}/attachments` +
    `?$select=id,name,contentType,size,isInline`;

  // Fetch message and attachment metadata in parallel
  const [res, attRes] = await Promise.all([
    fetch(graphUrl, { headers: { Authorization: `Bearer ${token}` } }),
    fetch(attUrl, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null),
  ]);

  const mail = await res.json();
  if (!res.ok) {
    const raw = mail?.error?.message || `Graph API error (${res.status})`;
    throw new Error(friendlyGraphError(raw, res.status));
  }

  let attachments = [];
  if (mail.hasAttachments && attRes && attRes.ok) {
    const attData = await attRes.json();
    attachments = (attData.value || [])
      .filter((a) => a['@odata.type'] === '#microsoft.graph.fileAttachment' && !a.isInline)
      .map((a) => ({
        id: a.id,
        name: a.name || 'attachment',
        contentType: a.contentType || 'application/octet-stream',
        size: Number(a.size) || 0,
      }));
  }

  const bodyType = mail.body?.contentType === 'html' ? 'html' : 'text';
  const bodyContent =
    bodyType === 'html'
      ? stripCidImages(mail.body?.content || '')
      : mail.body?.content || '';

  const detail = {
    id: mail.id,
    subject: mail.subject || '(No Subject)',
    fromName: mail.from?.emailAddress?.name || '',
    fromAddress: mail.from?.emailAddress?.address || 'Unknown',
    toAddresses: (mail.toRecipients || [])
      .map((r) => r.emailAddress?.address)
      .filter(Boolean),
    receivedDateTime: mail.receivedDateTime,
    isRead: Boolean(mail.isRead),
    hasAttachments: Boolean(mail.hasAttachments),
    attachments,
    bodyType,
    bodyContent,
  };

  setDetailCache(id, detail);
  return detail;
}

async function fetchAttachment(messageId, attachmentId) {
  const token = await getGraphToken();
  const mailbox = encodeURIComponent(process.env.IT_MAILBOX);
  const url =
    `https://graph.microsoft.com/v1.0/users/${mailbox}/messages/${encodeURIComponent(messageId)}` +
    `/attachments/${encodeURIComponent(attachmentId)}`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const att = await res.json();
  if (!res.ok) {
    const raw = att?.error?.message || `Graph API error (${res.status})`;
    throw new Error(friendlyGraphError(raw, res.status));
  }
  if (!att.contentBytes) {
    throw new Error('This attachment type cannot be downloaded directly.');
  }

  return {
    name: att.name || 'attachment',
    contentType: att.contentType || 'application/octet-stream',
    buffer: Buffer.from(att.contentBytes, 'base64'),
  };
}

function sendAttachmentBuffer(res, name, contentType, buffer) {
  const cleanName = String(name || 'attachment').replace(/[\r\n"]/g, '_');
  const encodedName = encodeURIComponent(cleanName);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', contentType || 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${cleanName}"; filename*=UTF-8''${encodedName}`
  );
  res.send(buffer);
}

// -----------------------------------------------------------------------------
// 3. Middleware
// -----------------------------------------------------------------------------
app.disable('x-powered-by');


// -----------------------------------------------------------------------------
// 4. API Routes (Direct Inbox — no sign-in)
// -----------------------------------------------------------------------------
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    mode: isDemoMode() ? 'demo' : 'live',
    authMethod: getAuthMethod(),
    entraConfigured: hasEntraConfig(),
    missingEnv: getMissingEnv(),
  });
});

app.get('/api/it-emails', async (req, res) => {
  if (isDemoMode()) {
    const missing = getMissingEnv();
    const emails = DEMO_EMAILS.map((m) => ({
      id: m.id,
      subject: m.subject,
      fromName: m.from.emailAddress.name,
      fromAddress: m.from.emailAddress.address,
      receivedDateTime: m.receivedDateTime,
      bodyPreview: m.bodyPreview,
      isRead: m.isRead,
      hasAttachments: m.hasAttachments,
    }));
    return res.json({
      demoMode: true,
      missingEnv: missing,
      mailbox: 'Demo Inbox (sample data)',
      fetchedAt: Date.now(),
      emails,
    });
  }

  try {
    const force = req.query.refresh === '1';
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;
    const result = await fetchInboxList(force, cursor);
    res.json({
      demoMode: false,
      mailbox: process.env.IT_MAILBOX,
      fetchedAt: result.fetchedAt,
      cached: result.cached,
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
      inboxTotal: result.inboxTotal,
      inboxUnread: result.inboxUnread,
      emails: result.emails,
    });
  } catch (err) {
    console.error('Failed to fetch inbox:', err.message);
    res.status(502).json({
      error: 'Failed to fetch emails from Microsoft Graph.',
      details: err.message,
    });
  }
});

app.get('/api/it-emails/:id', async (req, res) => {
  const id = req.params.id;
  if (!id || id.length > 512) {
    return res.status(400).json({ error: 'Invalid email ID.' });
  }

  if (isDemoMode()) {
    const mail = DEMO_EMAILS.find((m) => m.id === id);
    if (!mail) return res.status(404).json({ error: 'Email not found.' });
    return res.json({
      id: mail.id,
      subject: mail.subject,
      fromName: mail.from.emailAddress.name,
      fromAddress: mail.from.emailAddress.address,
      toAddresses: mail.toRecipients.map((r) => r.emailAddress.address),
      receivedDateTime: mail.receivedDateTime,
      isRead: mail.isRead,
      hasAttachments: mail.hasAttachments,
      attachments: (mail.attachments || []).map((a) => ({
        id: a.id,
        name: a.name,
        contentType: a.contentType,
        size: a.size,
      })),
      bodyType: mail.body.contentType,
      bodyContent: mail.body.content,
    });
  }

  try {
    const detail = await fetchEmailDetail(id);
    sendJsonFast(req, res, detail);
  } catch (err) {
    console.error('Failed to fetch email detail:', err.message);
    res.status(502).json({
      error: 'Failed to load email content from Microsoft Graph.',
      details: err.message,
    });
  }
});

app.get('/api/it-emails/:id/attachments/:attachmentId', async (req, res) => {
  const { id, attachmentId } = req.params;
  if (!id || id.length > 512 || !attachmentId || attachmentId.length > 512) {
    return res.status(400).json({ error: 'Invalid attachment request.' });
  }

  if (isDemoMode()) {
    const mail = DEMO_EMAILS.find((m) => m.id === id);
    const att = mail?.attachments?.find((a) => a.id === attachmentId);
    if (!att) return res.status(404).json({ error: 'Attachment not found.' });
    return sendAttachmentBuffer(res, att.name, att.contentType, Buffer.from(att.contentBytes, 'base64'));
  }

  try {
    const att = await fetchAttachment(id, attachmentId);
    sendAttachmentBuffer(res, att.name, att.contentType, att.buffer);
  } catch (err) {
    console.error('Failed to download attachment:', err.message);
    res.status(502).json({
      error: 'Failed to download attachment.',
      details: err.message,
    });
  }
});

// Fallback to single-page index.html

