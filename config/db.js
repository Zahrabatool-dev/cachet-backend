'use strict';

const mongoose = require('mongoose');

let connectionPromise = null;

// Cached so serverless invocations reuse one connection instead of opening a
// new one per request. Throws on failure instead of exiting the process,
// which would kill a serverless function without a useful response.
const connectDB = async () => {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  if (!connectionPromise) {
    connectionPromise = mongoose
      .connect(process.env.MONGO_URI, {
        serverSelectionTimeoutMS: 8000,
        socketTimeoutMS: 20000,
        maxPoolSize: 5,
        minPoolSize: 0,
      })
      .then(() => {
        console.log('MongoDB Connected');
        return mongoose.connection;
      })
      .catch((error) => {
        connectionPromise = null;
        console.error('MongoDB Connection Failed', error.message);
        throw error;
      });
  }
  return connectionPromise;
};

module.exports = connectDB;
