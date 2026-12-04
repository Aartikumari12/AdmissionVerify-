# AdmissionVerify – Digital Admission Document Verification System

Stack: HTML + CSS + Bootstrap + JavaScript (frontend) | Node.js + Express (backend) | JSON file DB

## Run
```
cd backend
npm install
npm start
```
Open http://localhost:3000

## Default admin
username: admin | password: admin123  (change it in db.json / code before real use)

## Demo serial numbers (Verify page)
CBSE-12-2024-001234  → REAL (Rahul Sharma, 12th Marksheet)
CBSE-10-2022-004321  → REAL (Rahul Sharma, 10th Marksheet)
Anything else        → FAKE / NOT FOUND

## Netlify note
Netlify sirf frontend host karta hai. Backend ko Render/Railway par deploy karo
and app.js me `const API = 'https://your-backend-url/api';` set karo.
