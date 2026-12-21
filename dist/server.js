import express from 'express';
import cors from 'cors';
const app = express();
const port = Number(process.env.PORT) || 5000;
// Middleware
app.use(express.json());
app.use(cors());
app.get('/', (req, res) => {
    res.send('TEST');
});
app.listen(port, () => {
    console.log(`Server listening on port ${port}`);
});
