# Refcryptlabs festive celebration
## Backend (Node 20+, PostgreSQL 13+)
    cd backend
    npm install
    # set the variables in .env.example in your shell or host
    npm run build && npm run migrate
    ADMIN_EMAIL=you@company.com ADMIN_PASSWORD='12+ characters' npm run create-admin
    npm start
Render: root `backend`, build `npm install && npm run build`, start `npm run migrate && npm start`.
Database: any managed PostgreSQL; use its connection string (with `sslmode=require` if needed).
## The website
`npm start` serves the site and API together on one address, so only one Render service is needed. Management: add `#admin` to the address.
Use a new, empty database. Before launch, sign in and save the staff list.
## Not built yet
React version, photo uploads, editors for milestones and greetings.
